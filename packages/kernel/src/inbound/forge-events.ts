import {
  CanonicalJsonError,
  SURFACES,
  parseInstant,
  sha256Canonical,
  zId,
} from '@procedureos/contracts';
import type {
  FieldError,
  Instant,
  Sha256,
  Surface,
  TenantResolverKey,
  Tx,
  UnboundContext,
} from '@procedureos/contracts';
import { z } from 'zod';
import type { ProvisioningTx } from '../db/tx.js';
import type { DeadLetterItem, TaskRegistry } from '../jobs/define-task.js';
import { isStrictObject } from '../pipeline/definition-checks.js';
import type { StrictPayload } from '../pipeline/definition-checks.js';
import { fieldError, fieldErrorsFromZod } from '../pipeline/field-errors.js';
import type { InboundOrdering } from './ledger.js';

/**
 * Forge event kinds (S02 design §5.11, S02-DR-095/096; IF-06). A Forge trigger function posts a
 * compact event to `POST /v1/events/forge/{eventKind}`; the kind says how the kernel checks the
 * payload, which key deduplicates it, and who processes it:
 *
 * - product kinds (S15, {@link ForgeEventRegistry.registerForgeEventKind}) are recorded in the
 *   inbound ledger and handed to their processor task in the same tenant transaction;
 * - lifecycle kinds (S03, {@link ForgeEventRegistry.registerLifecycleKind}) arrive before a tenant
 *   may exist: S03's handler binds the tenant inside the lifecycle transaction (`withUnboundTx`),
 *   and the kernel records the receipt there, processed.
 *
 * Which claims a trigger's invocation token carries, and whether the platform sends a delivery ID,
 * is unverified [VERIFY: SPK-01, SPK-03].
 */

/** Lower-case words joined by hyphens, e.g. `confluence-page-updated`; at most 64 characters. */
export const FORGE_EVENT_KIND_PATTERN = /^(?=.{1,64}$)[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/** Lifecycle kinds, e.g. `lifecycle-installed` (S03 design §4.5). */
export const LIFECYCLE_EVENT_KIND_PREFIX = 'lifecycle-';

/** A platform delivery or event ID as a dedupe key: printable ASCII, no spaces, at most 200. */
export const PLATFORM_DEDUPE_KEY_PATTERN = /^[!-~]{1,200}$/;

/** The surface a product event arrives from unless its kind names others. */
export const DEFAULT_FORGE_EVENT_SURFACES: readonly Surface[] = Object.freeze(['PRODUCT_TRIGGER']);

/** The ledger's consumer key for a Forge event kind (S02 design §3.3). */
export function forgeConsumerKey(kind: string): string {
  return `forge:${kind}`;
}

/**
 * The job a product kind's processor task receives: the ledger row to process. The processor
 * reads it with `InboundLedger.read` and settles it (`PROCESSED`, or `IGNORED_STALE` for an older
 * version, S02-DR-096).
 */
export const ForgeEventJob = z.strictObject({ inboundId: zId('ibe') });
export type ForgeEventJob = z.output<typeof ForgeEventJob>;

/**
 * `deadLetterItem` for processor tasks: the item names the ledger row (`INBOUND_EVENT`), which is
 * marked `DEAD_LETTERED` with it and reopened by a replay (S02 design §5.10).
 */
export function inboundDeadLetterItem(_tx: Tx, item: DeadLetterItem): Promise<DeadLetterItem> {
  const job = ForgeEventJob.safeParse(item.payload);
  if (!job.success) return Promise.resolve(item);
  return Promise.resolve({
    ...item,
    sourceKind: 'INBOUND_EVENT',
    inboundEventId: job.data.inboundId,
  });
}

/** The installation a verified lifecycle request names, from the FIT [VERIFY: SPK-01]. */
export type LifecycleInstallation = TenantResolverKey & {
  /** FIT `app.id`, the app ARI. */
  readonly appId: string;
  /** FIT module type, such as `jira:lifecycle`, when the token names one. */
  readonly moduleType: string | null;
};

/** What S03's lifecycle handler receives (IF-08). */
export type LifecycleEvent<T> = {
  readonly kind: string;
  readonly payload: T;
  /** The verified request without a tenant (PA-S02-05). */
  readonly context: UnboundContext;
  readonly installation: LifecycleInstallation;
};

/**
 * A product event kind (S15). The processor task is a `TENANT` task whose payload accepts
 * {@link ForgeEventJob}.
 */
export type ForgeEventKindSpec<P extends StrictPayload> = {
  /** e.g. `confluence-page-updated`; not `lifecycle-*`. */
  readonly kind: string;
  /** The compact payload: identifiers and metadata only, never content (S00 §7.5). */
  readonly schema: P;
  readonly processorTask: string;
  /**
   * The platform's delivery or event ID [VERIFY: SPK-03], or `undefined` to deduplicate by the
   * payload's hash: then two genuinely distinct events with identical payloads are one event
   * (E-19), so the schema must carry a distinguishing field such as a version or timestamp.
   */
  dedupeKey(payload: z.output<P>): string | undefined;
  /** Where the event sits in its source's order, e.g. a page and its version (S02-DR-096). */
  ordering?(payload: z.output<P>): InboundOrdering | undefined;
  /** When the source says the event happened. */
  occurredAt?(payload: z.output<P>): Instant | undefined;
  /** Surfaces (from the FIT's module key) the event may arrive from; default `PRODUCT_TRIGGER`. */
  readonly surfaces?: readonly Surface[];
};

/** A lifecycle event kind (S03). It arrives on the `LIFECYCLE` surface only. */
export type ForgeLifecycleKindSpec<P extends StrictPayload> = {
  /** `lifecycle-installed`, `lifecycle-upgraded`, … */
  readonly kind: string;
  readonly schema: P;
  /** As {@link ForgeEventKindSpec.dedupeKey}: the Forge event ID when the platform sends one. */
  dedupeKey(payload: z.output<P>): string | undefined;
  occurredAt?(payload: z.output<P>): Instant | undefined;
  /**
   * Runs in the lifecycle transaction (`withUnboundTx`). Before binding, row-level security shows
   * the transaction no tenant rows: the handler finds or creates the tenant through `utx.unbound`
   * (the tenancy resolver functions), calls `utx.bindTenant` once, and applies the event in the
   * transaction that returns. The kernel then records the receipt in that transaction. A handler
   * that binds no tenant refuses the event: the transaction rolls back and the caller gets 401. A
   * replay runs the handler again, so it must be idempotent by its own key (E-20); the ledger
   * answers the replay as a duplicate.
   */
  handle(utx: ProvisioningTx, event: LifecycleEvent<z.output<P>>): Promise<void>;
};

type KindBase = {
  readonly kind: string;
  readonly consumerKey: string;
  readonly schema: StrictPayload;
  readonly surfaces: readonly Surface[];
  readonly dedupeKey: (payload: unknown) => string | undefined;
  readonly ordering: (payload: unknown) => InboundOrdering | undefined;
  readonly occurredAt: (payload: unknown) => Instant | undefined;
};

/** A registered kind. Frozen. */
export type ForgeEventKind =
  | (KindBase & { readonly handling: 'PROCESSOR'; readonly processorTask: string })
  | (KindBase & {
      readonly handling: 'LIFECYCLE';
      readonly handle: (utx: ProvisioningTx, event: LifecycleEvent<unknown>) => Promise<void>;
    });

/** A Forge event as checked against its kind, ready to record. */
export type ParsedForgeEvent = {
  readonly kind: ForgeEventKind;
  /** As the schema parsed it. */
  readonly payload: Readonly<Record<string, unknown>>;
  readonly dedupeKey: string;
  readonly payloadHash: Sha256;
  readonly ordering?: InboundOrdering;
  readonly sourceOccurredAt?: Instant;
};

export type ForgeEventParse =
  | { readonly ok: true; readonly event: ParsedForgeEvent }
  | { readonly ok: false; readonly fieldErrors: readonly FieldError[] };

/** A kind definition is invalid, or its processor task is; raised while composing the process. */
export class ForgeEventDefinitionError extends Error {
  readonly kind: string;

  constructor(kind: string, problem: string) {
    super(`forge event kind ${kind}: ${problem}`);
    this.name = 'ForgeEventDefinitionError';
    this.kind = kind;
  }
}

/** A kind's extractor returned a value the ledger cannot hold: a defect in the kind (S15, S03). */
export class ForgeEventExtractorError extends Error {
  readonly kind: string;

  constructor(kind: string, problem: string) {
    super(`forge event kind ${kind}: ${problem}`);
    this.name = 'ForgeEventExtractorError';
    this.kind = kind;
  }
}

/** A sample of what the kernel enqueues, to check processor payload schemas at startup. */
const SAMPLE_JOB = { inboundId: 'ibe_01JF0000000000000000000000' };

/**
 * Checks `body` against `kind` (S02-DR-095): the strict schema, then the dedupe key (the platform
 * ID, else `sha256(JCS(payload))`), the order and the occurrence time. Field errors carry paths
 * and codes only, never submitted values. Throws {@link ForgeEventExtractorError} when an
 * extractor returns a value the ledger cannot hold.
 */
export function parseForgeEvent(kind: ForgeEventKind, body: unknown): ForgeEventParse {
  const parsed = kind.schema.safeParse(body);
  if (!parsed.success) {
    return { ok: false, fieldErrors: fieldErrorsFromZod(parsed.error.issues, body) };
  }
  const payload = parsed.data as Readonly<Record<string, unknown>>;
  let payloadHash: Sha256;
  try {
    payloadHash = sha256Canonical(payload);
  } catch (error) {
    if (!(error instanceof CanonicalJsonError)) throw error;
    return { ok: false, fieldErrors: [fieldError([], 'INVALID_FORMAT')] };
  }
  const fail = (problem: string) => new ForgeEventExtractorError(kind.kind, problem);

  const platformKey = kind.dedupeKey(payload);
  if (platformKey !== undefined && !PLATFORM_DEDUPE_KEY_PATTERN.test(platformKey)) {
    throw fail('dedupeKey must be 1 to 200 printable characters without spaces');
  }
  const ordering = kind.ordering(payload);
  if (
    ordering !== undefined &&
    (ordering.key.length < 1 ||
      ordering.key.length > 200 ||
      !Number.isSafeInteger(ordering.revision) ||
      ordering.revision < 0)
  ) {
    throw fail('ordering needs a key of 1 to 200 characters and a revision of 0 or more');
  }
  const occurredAt = kind.occurredAt(payload);
  if (occurredAt !== undefined && !parseInstant(occurredAt).ok) {
    throw fail('occurredAt must be an instant');
  }
  return {
    ok: true,
    event: {
      kind,
      payload,
      dedupeKey: platformKey ?? payloadHash,
      payloadHash,
      ...(ordering === undefined ? {} : { ordering }),
      ...(occurredAt === undefined ? {} : { sourceOccurredAt: occurredAt }),
    },
  };
}

const none = (): undefined => undefined;

/**
 * Every Forge event kind the process accepts (IF-06). Filled while composing the process, then
 * sealed against the task registry; the events route answers `NOT_FOUND` for any other kind.
 */
export class ForgeEventRegistry {
  readonly #kinds = new Map<string, ForgeEventKind>();
  #sealed = false;

  /** A product event kind (S15): ledger row and processor job in one tenant transaction. */
  registerForgeEventKind<P extends StrictPayload>(spec: ForgeEventKindSpec<P>): this {
    const fail = (problem: string) => new ForgeEventDefinitionError(spec.kind, problem);
    const base = this.#base(spec, fail);
    if (spec.kind.startsWith(LIFECYCLE_EVENT_KIND_PREFIX)) {
      throw fail('lifecycle kinds register with registerLifecycleKind');
    }
    if (typeof spec.processorTask !== 'string' || spec.processorTask.length === 0) {
      throw fail('processorTask must name a task');
    }
    const surfaces = spec.surfaces ?? DEFAULT_FORGE_EVENT_SURFACES;
    if (
      surfaces.length === 0 ||
      new Set(surfaces).size !== surfaces.length ||
      surfaces.some((surface) => !(SURFACES as readonly string[]).includes(surface))
    ) {
      throw fail('surfaces must be distinct known surfaces');
    }
    if (surfaces.some((surface) => surface === 'LIFECYCLE' || surface === 'WORKER')) {
      throw fail('product events never arrive on the LIFECYCLE or WORKER surface');
    }
    if (spec.ordering !== undefined && typeof spec.ordering !== 'function') {
      throw fail('ordering must be a function');
    }
    this.#add({
      ...base,
      handling: 'PROCESSOR',
      processorTask: spec.processorTask,
      surfaces: Object.freeze([...surfaces]),
      ordering:
        spec.ordering === undefined
          ? none
          : (payload) => spec.ordering?.call(spec, payload as z.output<P>),
    });
    return this;
  }

  /**
   * A lifecycle event kind (S03, IF-08): handled in the lifecycle transaction before a tenant is
   * known (see {@link ForgeLifecycleKindSpec.handle}).
   */
  registerLifecycleKind<P extends StrictPayload>(spec: ForgeLifecycleKindSpec<P>): this {
    const fail = (problem: string) => new ForgeEventDefinitionError(spec.kind, problem);
    const base = this.#base(spec, fail);
    if (!spec.kind.startsWith(LIFECYCLE_EVENT_KIND_PREFIX)) {
      throw fail(`lifecycle kinds start with ${LIFECYCLE_EVENT_KIND_PREFIX}`);
    }
    if (typeof spec.handle !== 'function') throw fail('handle must be a function');
    this.#add({
      ...base,
      handling: 'LIFECYCLE',
      surfaces: Object.freeze(['LIFECYCLE'] as const),
      ordering: none,
      handle: (utx, event) => spec.handle(utx, event as LifecycleEvent<z.output<P>>),
    });
    return this;
  }

  /**
   * Ends registration. Every processor task must be in `tasks`, `TENANT`-scoped and accept
   * {@link ForgeEventJob}; throws {@link ForgeEventDefinitionError} otherwise.
   */
  seal(tasks: TaskRegistry): this {
    for (const kind of this.#kinds.values()) {
      if (kind.handling !== 'PROCESSOR') continue;
      const fail = (problem: string) =>
        new ForgeEventDefinitionError(kind.kind, `processorTask ${kind.processorTask} ${problem}`);
      const task = tasks.get(kind.processorTask);
      if (task === undefined) throw fail('is not a registered task');
      if (task.scope !== 'TENANT') throw fail('must be a TENANT task');
      if (!task.payload.safeParse(SAMPLE_JOB).success) {
        throw fail('must accept the ForgeEventJob payload { inboundId }');
      }
    }
    this.#sealed = true;
    return this;
  }

  get sealed(): boolean {
    return this.#sealed;
  }

  get(kind: string): ForgeEventKind | undefined {
    return this.#kinds.get(kind);
  }

  /** Registered kinds, for the `event_kind` metric label (S02 design §8.2). */
  kinds(): readonly string[] {
    return [...this.#kinds.keys()];
  }

  #base(
    spec: {
      readonly kind: string;
      readonly schema: StrictPayload;
      dedupeKey(payload: never): string | undefined;
      occurredAt?(payload: never): Instant | undefined;
    },
    fail: (problem: string) => ForgeEventDefinitionError,
  ): Omit<KindBase, 'surfaces' | 'ordering'> {
    if (this.#sealed) throw fail('the registry is sealed');
    if (typeof spec.kind !== 'string' || !FORGE_EVENT_KIND_PATTERN.test(spec.kind)) {
      throw fail('kind must be lower-case words joined by hyphens, at most 64 characters');
    }
    if (this.#kinds.has(spec.kind)) throw fail('is already registered');
    if (!isStrictObject(spec.schema)) throw fail('schema must be a strict object schema');
    if (typeof spec.dedupeKey !== 'function') throw fail('dedupeKey must be a function');
    if (spec.occurredAt !== undefined && typeof spec.occurredAt !== 'function') {
      throw fail('occurredAt must be a function');
    }
    return {
      kind: spec.kind,
      consumerKey: forgeConsumerKey(spec.kind),
      schema: spec.schema,
      dedupeKey: (payload) => spec.dedupeKey.call(spec, payload as never),
      occurredAt: (payload) =>
        spec.occurredAt === undefined ? undefined : spec.occurredAt.call(spec, payload as never),
    };
  }

  #add(kind: ForgeEventKind): void {
    this.#kinds.set(kind.kind, Object.freeze(kind));
  }
}
