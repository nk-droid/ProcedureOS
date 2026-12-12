import type {
  CorrelationId,
  FieldError,
  IdGenerator,
  JobScheduler,
  PrefixedId,
  TenantId,
  TrustedContext,
  Tx,
  UnboundContext,
} from '@procedureos/contracts';
import { txTenant } from '../db/tx.js';
import type { Database, ProvisioningTx } from '../db/tx.js';
import { KernelInvariantError } from '../errors/invariant.js';
import { fieldError } from '../pipeline/field-errors.js';
import { parseForgeEvent } from './forge-events.js';
import type { ForgeEventKind, LifecycleInstallation, ParsedForgeEvent } from './forge-events.js';
import { InboundLedger } from './ledger.js';
import type { InboundClaim } from './ledger.js';

/**
 * Forge event ingress (S02 design §5.11; S02-DR-095, S02-AC-034, NFR-REL-003). A trigger delivers
 * an event once or more; the kernel records it once in the inbound ledger and, in the same
 * transaction, schedules its processing, so a redelivery finds the row, counts it and schedules
 * nothing. Lifecycle events take the unbound path: S03's handler binds the tenant inside the
 * lifecycle transaction and the receipt is recorded there, already processed.
 */

/** What the ledger says about one delivery. */
export type ForgeEventReceipt = {
  readonly tenantId: TenantId;
  readonly inboundId: PrefixedId<'ibe'>;
  /** An earlier delivery recorded the event: nothing was scheduled or applied for this one. */
  readonly duplicate: boolean;
  /** Deliveries counted so far, this one included. */
  readonly deliveryCount: number;
};

/**
 * `ACCEPTED`: recorded for the first time (202). `DUPLICATE`: recorded before (200). `REJECTED`:
 * the payload does not match its kind (400; nothing recorded). `REFUSED`: a lifecycle handler bound
 * no tenant (401; rolled back).
 */
export type ForgeEventOutcome =
  | { readonly result: 'ACCEPTED' | 'DUPLICATE'; readonly receipt: ForgeEventReceipt }
  | { readonly result: 'REJECTED'; readonly fieldErrors: readonly FieldError[] }
  | { readonly result: 'REFUSED' };

export type ForgeEventIngressOptions = {
  readonly db: Pick<Database, 'withTenantTx' | 'withUnboundTx'>;
  /** Schedules product kinds' processor jobs; the task registry must hold every processor. */
  readonly scheduler: JobScheduler;
  readonly ids: IdGenerator;
  /** `statement_timeout` of product event transactions; default 5,000 ms. */
  readonly timeoutMs?: number;
};

/** The ledger's payload backstop (`inbound_payload_ck`: 64 KiB of jsonb text) refused the event. */
class PayloadTooLarge extends Error {}

/** The lifecycle handler bound no tenant; thrown to roll the transaction back. */
class LifecycleRefused extends Error {}

const PAYLOAD_CHECK = 'inbound_payload_ck';

function isPayloadCheck(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === '23514' &&
    (error as { constraint?: unknown }).constraint === PAYLOAD_CHECK
  );
}

const TOO_LARGE: ForgeEventOutcome = {
  result: 'REJECTED',
  fieldErrors: [fieldError([], 'PAYLOAD_TOO_LARGE')],
};

function outcomeOf(tenantId: TenantId, claim: InboundClaim): ForgeEventOutcome {
  const receipt: ForgeEventReceipt = {
    tenantId,
    inboundId: claim.id,
    duplicate: claim.duplicate,
    deliveryCount: claim.duplicate ? claim.deliveryCount : 1,
  };
  return { result: claim.duplicate ? 'DUPLICATE' : 'ACCEPTED', receipt };
}

export class ForgeEventIngress {
  readonly #db: ForgeEventIngressOptions['db'];
  readonly #scheduler: JobScheduler;
  readonly #ledger: InboundLedger;
  readonly #timeoutMs: number | undefined;

  constructor(options: ForgeEventIngressOptions) {
    this.#db = options.db;
    this.#scheduler = options.scheduler;
    this.#ledger = new InboundLedger({ ids: options.ids });
    this.#timeoutMs = options.timeoutMs;
  }

  /**
   * A product event for `ctx`'s tenant: the ledger row (`RECEIVED`) and the processor job
   * (`jobKey inbound:<inboundId>`, payload `{ inboundId }`) commit together, or, for a duplicate,
   * only `delivery_count + 1`. A concurrent delivery of the same event waits for this one and is
   * then a duplicate.
   */
  async receive(
    ctx: TrustedContext,
    kind: ForgeEventKind,
    body: unknown,
  ): Promise<ForgeEventOutcome> {
    if (kind.handling !== 'PROCESSOR') {
      throw new KernelInvariantError(
        'forge_events.lifecycle_kind',
        `${kind.kind} is a lifecycle kind`,
      );
    }
    const parsed = parseForgeEvent(kind, body);
    if (!parsed.ok) return { result: 'REJECTED', fieldErrors: parsed.fieldErrors };
    const { event } = parsed;
    try {
      const claim = await this.#db.withTenantTx(
        ctx,
        this.#timeoutMs === undefined ? {} : { timeoutMs: this.#timeoutMs },
        async (tx) => {
          const recorded = await this.#record(tx, event, ctx.correlationId, 'RECEIVED');
          if (!recorded.duplicate) {
            await this.#scheduler.schedule(tx, {
              task: kind.processorTask,
              tenantId: ctx.tenantId,
              payload: { inboundId: recorded.id },
              jobKey: `inbound:${recorded.id}`,
            });
          }
          return recorded;
        },
      );
      return outcomeOf(ctx.tenantId, claim);
    } catch (error) {
      if (error instanceof PayloadTooLarge) return TOO_LARGE;
      throw error;
    }
  }

  /**
   * A lifecycle event (PA-S02-05): `withUnboundTx`, then the kind's handler, which binds the
   * tenant, then the receipt in the bound transaction, settled `PROCESSED`. A replay runs the
   * handler again (idempotent by its own key, E-20) and is answered as a duplicate.
   */
  async receiveLifecycle(
    ctx: UnboundContext,
    installation: LifecycleInstallation,
    kind: ForgeEventKind,
    body: unknown,
  ): Promise<ForgeEventOutcome> {
    if (kind.handling !== 'LIFECYCLE') {
      throw new KernelInvariantError('forge_events.product_kind', `${kind.kind} is a product kind`);
    }
    const parsed = parseForgeEvent(kind, body);
    if (!parsed.ok) return { result: 'REJECTED', fieldErrors: parsed.fieldErrors };
    const { event } = parsed;
    try {
      return await this.#db.withUnboundTx(ctx, async (utx) => {
        let bound: Tx | undefined;
        const handle: ProvisioningTx = {
          unbound: utx.unbound,
          bindTenant: async (tenantId) => {
            bound = await utx.bindTenant(tenantId);
            return bound;
          },
        };
        await kind.handle(handle, {
          kind: kind.kind,
          payload: event.payload,
          context: ctx,
          installation,
        });
        if (bound === undefined) throw new LifecycleRefused();
        const claim = await this.#record(bound, event, ctx.correlationId, 'PROCESSING');
        if (!claim.duplicate) await this.#ledger.settle(bound, claim.id, 'PROCESSED');
        return outcomeOf(txTenant(bound), claim);
      });
    } catch (error) {
      if (error instanceof LifecycleRefused) return { result: 'REFUSED' };
      if (error instanceof PayloadTooLarge) return TOO_LARGE;
      throw error;
    }
  }

  async #record(
    tx: Tx,
    event: ParsedForgeEvent,
    correlationId: CorrelationId,
    status: 'RECEIVED' | 'PROCESSING',
  ): Promise<InboundClaim> {
    try {
      return await this.#ledger.receive(tx, {
        source: 'FORGE_EVENT',
        consumerKey: event.kind.consumerKey,
        dedupeKey: event.dedupeKey,
        eventKind: event.kind.kind,
        status,
        ...(event.ordering === undefined ? {} : { ordering: event.ordering }),
        ...(event.sourceOccurredAt === undefined
          ? {}
          : { sourceOccurredAt: event.sourceOccurredAt }),
        payload: event.payload,
        payloadHash: event.payloadHash,
        correlationId,
      });
    } catch (error) {
      if (isPayloadCheck(error)) throw new PayloadTooLarge();
      throw error;
    }
  }
}
