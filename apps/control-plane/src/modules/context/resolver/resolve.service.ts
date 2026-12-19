import {
  AdapterResult,
  parseContextContract,
  parseContextRef,
  sha256Canonical,
} from '@procedureos/contracts';
import type {
  AdapterContext,
  CheckpointKind,
  Clock,
  ContextContractV1,
  ContextObjectType,
  ContextSnapshot,
  ContextSourceDeclaration,
  ContextSourceSystem,
  CssId,
  DataOrigin,
  FactSchemaV1,
  IdGenerator,
  Instant,
  MappingResolutionState,
  ObservedObject,
  OptionalDefault,
  RegisterBindingV1,
  ScopeRef,
  ScopeResolution,
  Sha256,
  TenantId,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import { ADAPTER_CALL_DEADLINE_MS, RESOLUTION_DEADLINE_MS } from '@procedureos/extension-sdk';
import type {
  ContextAdapter,
  ContextProfileV1,
  DeclarativeFieldRule,
} from '@procedureos/extension-sdk';
import {
  DomainRejection,
  KernelError,
  KernelInvariantError,
  fieldError,
} from '@procedureos/kernel';
import type { Database } from '@procedureos/kernel';
import type { SubjectResolution } from '../app/subject-resolution.js';
import { computeCoverage } from '../domain/coverage.js';
import { DERIVER_ENGINE_VERSION } from '../domain/deriver/derive.js';
import type {
  DerivationRecord,
  ResolvedScopeValue,
  SourceEvidence,
} from '../domain/deriver/types.js';
import { freshnessEligibility, sourceFreshUntil } from '../domain/freshness.js';
import { interactivePrincipal } from '../domain/principal-policy.js';
import type { EvaluationPrincipal } from '../domain/principal-policy.js';
import { buildSnapshot } from '../domain/snapshot-builder.js';
import type { SnapshotBuildInput, SourceRecord } from '../domain/snapshot-builder.js';
import { evaluateFact } from '../domain/state.js';
import { findPublishedContract, findSandboxContract } from '../infra/registry-repository.js';
import type { StoredContract } from '../infra/registry-repository.js';
import { latestRunSnapshot, readSnapshot } from '../infra/snapshot-repository.js';
import { findReusable, reuseSnapshot } from './reuse.js';
import type { SnapshotWriter } from './snapshot-writer.js';

/** `ContextResolver.resolve` input (design §4.2, IF-15). */
export type ResolveRequest = {
  readonly contractRef: string;
  readonly contractHash?: Sha256;
  readonly scope: ScopeRef;
  readonly checkpoint: CheckpointKind;
  readonly runId?: ContextSnapshot['runId'];
  readonly sandbox?: boolean;
  readonly forceRefresh?: boolean;
  readonly dataOrigin?: DataOrigin;
  readonly namespace?: string;
};

/** A tenant's register binding of a source (IF-08); `null` when the tenant has none. */
export type RegisterBindings = {
  bindingFor(tx: Tx, tenantId: TenantId, sourceKey: string): Promise<RegisterBindingV1 | null>;
};

/** What the resolver reads from the extension catalog. */
export type ResolverCatalog = {
  adapter(ref: string): ContextAdapter | undefined;
  profiles(): readonly ContextProfileV1[];
};

export type ContextResolverDeps = {
  readonly db: Pick<Database, 'withTenantTx'>;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly registry: {
    getFactSchema(tx: Tx, tenantId: TenantId, ref: string): Promise<FactSchemaV1 | null>;
  };
  readonly catalog: ResolverCatalog;
  readonly subjects: Pick<
    SubjectResolution,
    'resolveSubject' | 'resolveScopeDimensions' | 'externalValuesFor'
  >;
  readonly bindings: RegisterBindings;
  readonly writer: Pick<SnapshotWriter, 'write'>;
  /** Per call and per resolution (S05-DR-061); tests shorten them. */
  readonly callDeadlineMs?: number;
  readonly resolutionDeadlineMs?: number;
};

type PlannedSource = {
  readonly key: string;
  readonly role: 'REQUIRED' | 'OPTIONAL';
  readonly adapterRef: SourceRecord['adapterRef'];
  readonly adapter: ContextAdapter | undefined;
  readonly declaration: ContextSourceDeclaration | undefined;
  readonly binding: RegisterBindingV1 | null;
  /** Dimension → external values; `null` when a scope dimension has none for the source. */
  readonly bound: Record<string, string[]> | null;
  readonly maxAgeSeconds: number | undefined;
};

type Plan = {
  readonly stored: StoredContract;
  readonly contract: ContextContractV1;
  readonly scopeHash: Sha256;
  readonly scopeResolution: ScopeResolution;
  readonly sources: readonly PlannedSource[];
  readonly previous: SnapshotBuildInput['previous'];
};

type Queried = { readonly source: PlannedSource; readonly result: AdapterResult | null };

const TIMED_OUT = Symbol('timed out');

async function within<T>(promise: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => {
      resolve(TIMED_OUT);
    }, ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

const plus = (at: Instant, ms: number) => new Date(Date.parse(at) + ms).toISOString() as Instant;

const precondition = (detail: string) =>
  new DomainRejection('PRECONDITION_FAILED', {
    fieldErrors: [fieldError([], `CUSTOM:${detail}`)],
    reason: detail,
  });

function systemOf(objectType: ContextObjectType | undefined): ContextSourceSystem {
  if (objectType?.startsWith('JIRA_') === true) return 'JIRA';
  if (objectType?.startsWith('CONFLUENCE_') === true) return 'CONFLUENCE';
  return 'PROCEDUREOS';
}

function scopeState(resolution: ScopeResolution): MappingResolutionState {
  return resolution.dimensions.find((d) => d.state !== 'RESOLVED')?.state ?? 'RESOLVED';
}

const scopeHashOf = (scope: ScopeRef): Sha256 =>
  scope.kind === 'QUALIFICATION_SCOPE' ? scope.scopeHash : sha256Canonical(scope.dimensions);

/** Contract `optionalDefaults` of one fact, keyed by field (S05-DR-038). */
function defaultsOf(
  contract: ContextContractV1,
  fact: string,
): Record<string, OptionalDefault> | undefined {
  const entries = Object.entries(contract.optionalDefaults)
    .filter(([key]) => key.startsWith(`${fact}.`))
    .map(([key, value]) => [key.slice(fact.length + 1), value] as const);
  return entries.length === 0 ? undefined : Object.fromEntries(entries);
}

function observedOf(records: readonly DerivationRecord[]): ObservedObject[] {
  return records.map((r) => ({
    key: r.objectKey,
    version: r.version,
    verified: r.verified,
    domain: { ...r.fields },
    scopeValues: Object.fromEntries(
      Object.entries(r.scopeValues).map(([dim, v]) => [
        dim,
        { external: v.external, canonical: v.canonical, state: v.state },
      ]),
    ),
  }));
}

/**
 * The context resolver (design §5.5, IF-15). `resolve` maps the principal, checks the contract,
 * hash and checkpoint, reuses a fresh snapshot of the same user, else binds the scope into each
 * source's registered template, queries the sources in parallel outside any transaction within
 * the deadlines, derives, gates and folds the facts and writes the snapshot in one transaction.
 * Upstream failures become coverage, never errors (S05-DR-140). Discovery, candidate verification
 * and context-object upserts are not wired yet (T05-014, T05-016, T05-024).
 */
export class ContextResolver {
  readonly #deps: ContextResolverDeps;

  constructor(deps: ContextResolverDeps) {
    this.#deps = deps;
  }

  async resolve(ctx: TrustedContext, req: ResolveRequest): Promise<ContextSnapshot> {
    const sandbox = req.sandbox === true;
    const decision = interactivePrincipal(ctx.principal, sandbox);
    if (!decision.ok) throw precondition(decision.detail);
    const principal = decision.principal;
    const now = this.#deps.clock.now();
    const planned = await this.#deps.db.withTenantTx(ctx, {}, (tx) =>
      this.#plan(tx, ctx, req, principal, now),
    );
    if ('reused' in planned) return planned.reused;
    const queried = await Promise.all(
      planned.sources.map((source) => this.#query(ctx, source, principal, now, sandbox)),
    );
    try {
      return await this.#deps.db.withTenantTx(ctx, {}, (tx) =>
        this.#record(tx, ctx, req, planned, queried, principal, now),
      );
    } catch (error) {
      if (error instanceof KernelError) throw error;
      // Nothing was persisted (E10); the caller may retry.
      throw new DomainRejection('DEPENDENCY_UNAVAILABLE', { reason: 'SNAPSHOT_WRITE_FAILED' });
    }
  }

  /**
   * CDR-021 at the controlled action, inside the caller's transaction (design §4.4 item 7): a
   * CHECKPOINT or ON_DEMAND snapshot evaluated as the invoking user, fresh at `at`.
   */
  async assertFresh(tx: Tx, ctx: TrustedContext, snapshotId: CssId, at: Instant): Promise<void> {
    const stored = await readSnapshot(tx, ctx.tenantId, snapshotId);
    if (stored === null) throw new DomainRejection('NOT_FOUND', { reason: 'SNAPSHOT_NOT_FOUND' });
    const s = stored.snapshot;
    const eligibility = freshnessEligibility(
      {
        purpose: s.purpose,
        accessContext: s.evaluation.accessContext,
        sandbox: s.sandbox,
        freshUntil: s.evaluation.freshUntil,
      },
      at,
    );
    if (eligibility.ok) return;
    if (eligibility.code === 'CONTEXT_STALE') {
      // The catalog's CONTEXT_STALE remediation is REFRESH.
      throw new DomainRejection('CONTEXT_STALE', { reason: 'FRESHNESS_EXCEEDED' });
    }
    throw precondition(eligibility.detail);
  }

  async getSnapshot(ctx: TrustedContext, snapshotId: CssId): Promise<ContextSnapshot> {
    const stored = await this.#deps.db.withTenantTx(ctx, {}, (tx) =>
      readSnapshot(tx, ctx.tenantId, snapshotId),
    );
    if (stored === null) throw new DomainRejection('NOT_FOUND', { reason: 'SNAPSHOT_NOT_FOUND' });
    return stored.snapshot;
  }

  async #contract(tx: Tx, tenantId: TenantId, req: ResolveRequest): Promise<StoredContract> {
    const ref = parseContextRef(req.contractRef, 'context-contract');
    if (!ref.ok) {
      throw new DomainRejection('VALIDATION_FAILED', {
        fieldErrors: [fieldError(['contractRef'], 'INVALID_FORMAT')],
        reason: 'CONTRACT_REF_INVALID',
      });
    }
    const { key, version } = ref.value;
    const sandboxDraft =
      req.sandbox === true && req.contractHash !== undefined
        ? await findSandboxContract(tx, tenantId, key, version, req.contractHash)
        : null;
    const stored = sandboxDraft ?? (await findPublishedContract(tx, tenantId, key, version));
    if (stored === null) throw new DomainRejection('NOT_FOUND', { reason: 'CONTRACT_NOT_FOUND' });
    if (req.contractHash !== undefined && req.contractHash !== stored.hash) {
      throw precondition('CONTRACT_HASH_MISMATCH');
    }
    return stored;
  }

  async #plan(
    tx: Tx,
    ctx: TrustedContext,
    req: ResolveRequest,
    principal: EvaluationPrincipal,
    now: Instant,
  ): Promise<Plan | { readonly reused: ContextSnapshot }> {
    const tenantId = ctx.tenantId;
    const stored = await this.#contract(tx, tenantId, req);
    const parsed = parseContextContract(stored.body);
    if (!parsed.ok) {
      throw new KernelInvariantError(
        'context.stored_value_invalid',
        `stored contract ${stored.ref} is malformed`,
      );
    }
    const contract = parsed.contract;
    if (!contract.checkpoints.includes(req.checkpoint)) {
      throw new DomainRejection('VALIDATION_FAILED', {
        fieldErrors: [fieldError(['checkpoint'], 'CUSTOM:CHECKPOINT_NOT_DECLARED')],
        reason: 'CHECKPOINT_NOT_DECLARED',
      });
    }
    const prohibited = new Set<string>(contract.sources.prohibited);
    const declared = [
      ...contract.sources.required.map((s) => ({ s, role: 'REQUIRED' as const })),
      ...contract.sources.optional.map((s) => ({ s, role: 'OPTIONAL' as const })),
    ].filter(({ s }) => !prohibited.has(s.key) && !prohibited.has(s.adapterRef));
    const sandbox = req.sandbox === true;
    if (
      !sandbox &&
      declared.some(
        ({ s }) => this.#deps.catalog.adapter(s.adapterRef)?.capabilities.live === false,
      )
    ) {
      throw precondition('FIXTURE_ADAPTER_IN_LIVE');
    }

    const scopeHash = scopeHashOf(req.scope);
    const previousRow =
      req.runId === undefined ? null : await latestRunSnapshot(tx, tenantId, req.runId, stored.id);
    const previous =
      previousRow === null
        ? null
        : { id: previousRow.snapshot.id, facts: previousRow.snapshot.facts };
    const reusable = await findReusable(
      tx,
      tenantId,
      {
        contractId: stored.id,
        contractHash: stored.hash,
        scopeHash,
        checkpoint: req.checkpoint,
        principalRef: principal.principalRef,
        accessContext: principal.accessContext,
        ...(req.forceRefresh === true ? { forceRefresh: true } : {}),
      },
      now,
    );
    if (reusable !== null) {
      const copy = reuseSnapshot(reusable, {
        id: this.#deps.ids.next('css'),
        evaluationTime: now,
        ...(req.runId === undefined ? {} : { runId: req.runId }),
        previous,
        correlationId: ctx.correlationId,
        createdAt: now,
      });
      return { reused: await this.#deps.writer.write(tx, tenantId, copy) };
    }

    const scopeResolution = await this.#deps.subjects.resolveScopeDimensions(tx, tenantId, {
      dimensions: req.scope.dimensions.map((d) => ({
        dimension: d.dimension,
        canonicalKind: d.canonicalKind,
        canonicalId: d.canonicalId,
      })),
      at: now,
    });
    const declarations = new Map(
      this.#deps.catalog
        .profiles()
        .flatMap((p) => p.sources)
        .map((s) => [s.key, s]),
    );
    const sources: PlannedSource[] = [];
    for (const { s, role } of declared) {
      const adapter = this.#deps.catalog.adapter(s.adapterRef);
      const binding = await this.#deps.bindings.bindingFor(tx, tenantId, s.key);
      const bound =
        adapter === undefined || binding === null
          ? null
          : await this.#bind(tx, tenantId, binding, req.scope, now);
      sources.push({
        key: s.key,
        role,
        adapterRef: s.adapterRef,
        adapter,
        declaration: declarations.get(s.key),
        binding,
        bound,
        maxAgeSeconds:
          s.maxAgeSeconds ??
          contract.freshness.perSource?.[s.key] ??
          contract.freshness.maxAgeSeconds,
      });
    }
    return { stored, contract, scopeHash, scopeResolution, sources, previous };
  }

  /** Scope → template values through `externalValuesFor` (S05-DR-070); `null` if one is unmapped. */
  async #bind(
    tx: Tx,
    tenantId: TenantId,
    binding: RegisterBindingV1,
    scope: ScopeRef,
    now: Instant,
  ): Promise<Record<string, string[]> | null> {
    const values: Record<string, string[]> = {};
    for (const [dimension, spec] of Object.entries(binding.scopeFieldBindings)) {
      const subject = scope.dimensions.find((d) => d.dimension === dimension);
      if (subject === undefined) continue;
      const external = await this.#deps.subjects.externalValuesFor(
        tx,
        tenantId,
        {
          canonicalKind: spec.mappingKind,
          canonicalId: subject.canonicalId,
          externalSystem: 'JIRA',
          externalRefType: 'JIRA_FIELD_VALUE',
          externalFieldKey: spec.fieldId,
          at: now,
        },
        spec.stableIdExact === true ? { stableIdExact: true } : {},
      );
      if (external.state !== 'RESOLVED' || external.values.length === 0) return null;
      values[dimension] = [...external.values];
    }
    return values;
  }

  async #query(
    ctx: TrustedContext,
    source: PlannedSource,
    principal: EvaluationPrincipal,
    now: Instant,
    sandbox: boolean,
  ): Promise<Queried> {
    const { adapter, binding, bound } = source;
    if (adapter === undefined || binding === null || bound === null)
      return { source, result: null };
    const callMs = Math.min(
      this.#deps.callDeadlineMs ?? ADAPTER_CALL_DEADLINE_MS,
      this.#deps.resolutionDeadlineMs ?? RESOLUTION_DEADLINE_MS,
    );
    const actx: AdapterContext = {
      tenantId: ctx.tenantId,
      accessContext: principal.accessContext,
      principal: ctx.principal,
      deadline: plus(now, callMs),
      correlationId: ctx.correlationId,
      clock: this.#deps.clock,
      sandbox,
    };
    const failed = (outcome: 'TIMEOUT' | 'ERROR'): AdapterResult => ({
      outcome,
      records: [],
      completeness: {
        assertedComplete: false,
        pagesFetched: 0,
        recordsReturned: 0,
        truncated: false,
        paginationConsistent: true,
      },
      access: { permissionLimited: 'UNDETERMINABLE', issueSecurity: 'N/A' },
      unsupportedFields: [],
      missingScopes: [],
      checkedAt: this.#deps.clock.now(),
      durationMs: Math.max(0, Date.parse(this.#deps.clock.now()) - Date.parse(now)),
      callPath: adapter.capabilities.callPaths[0] ?? 'GATEWAY_USER',
    });
    try {
      const raw = await within(
        adapter.query(actx, {
          op: 'SEARCH',
          sourceKey: source.key,
          binding,
          boundValues: bound,
        }),
        callMs,
      );
      if (raw === TIMED_OUT) return { source, result: failed('TIMEOUT') };
      const parsed = AdapterResult.safeParse(raw);
      return { source, result: parsed.success ? parsed.data : failed('ERROR') };
    } catch {
      // An adapter throws only for defects; the source is still coverage (S05-DR-140).
      return { source, result: failed('ERROR') };
    }
  }

  /** Record scope values → canonical IDs at evaluation time (IF-17, S05-DR-056). */
  async #records(
    tx: Tx,
    tenantId: TenantId,
    { source, result }: Queried,
    now: Instant,
  ): Promise<DerivationRecord[]> {
    if (result === null || source.binding === null) return [];
    const scopeBindings = source.binding.scopeFieldBindings;
    const cache = new Map<string, ResolvedScopeValue>();
    const resolve = async (dimension: string, external: string | null) => {
      const spec = Object.hasOwn(scopeBindings, dimension) ? scopeBindings[dimension] : undefined;
      if (external === null || spec === undefined) {
        return { external, canonical: null, state: 'UNMAPPED' as const };
      }
      const key = `${dimension}\u0000${external}`;
      const hit = cache.get(key);
      if (hit !== undefined) return hit;
      let value: ResolvedScopeValue;
      try {
        const r = await this.#deps.subjects.resolveSubject(
          tx,
          tenantId,
          {
            canonicalKind: spec.mappingKind,
            externalSystem: 'JIRA',
            externalRefType: 'JIRA_FIELD_VALUE',
            externalFieldKey: spec.fieldId,
            externalValue: external,
            at: now,
          },
          spec.stableIdExact === true ? { stableIdExact: true } : {},
        );
        value = {
          external,
          canonical: r.state === 'RESOLVED' ? (r.canonicalIds[0] ?? null) : null,
          state: r.state,
          mappingIds: r.mappings.map((m) => m.id),
        };
      } catch (error) {
        if (!(error instanceof DomainRejection)) throw error;
        value = { external, canonical: null, state: 'UNMAPPED' };
      }
      cache.set(key, value);
      return value;
    };
    const records: DerivationRecord[] = [];
    for (const record of result.records) {
      const scopeValues: Record<string, ResolvedScopeValue> = {};
      for (const [dimension, external] of Object.entries(record.scopeValues)) {
        scopeValues[dimension] = await resolve(dimension, external);
      }
      records.push({
        objectKey: record.objectKey,
        version: record.version,
        verified: source.adapter?.kind === 'AUTHORITATIVE',
        provenance: 'AUTHORITATIVE_SOURCE',
        queryMethod: 'DIRECT_SOURCE_API',
        fields: record.fields,
        scopeValues,
      });
    }
    return records;
  }

  #rulesFor(schemaRef: string): {
    readonly rules: readonly DeclarativeFieldRule[];
    readonly profile: ContextProfileV1['ref'] | null;
  } {
    for (const profile of this.#deps.catalog.profiles()) {
      const set = profile.deriverRules.find((r) => r.schemaRef === schemaRef);
      if (set !== undefined) return { rules: set.rules, profile: profile.ref };
    }
    return { rules: [], profile: null };
  }

  async #record(
    tx: Tx,
    ctx: TrustedContext,
    req: ResolveRequest,
    plan: Plan,
    queried: readonly Queried[],
    principal: EvaluationPrincipal,
    now: Instant,
  ): Promise<ContextSnapshot> {
    const tenantId = ctx.tenantId;
    const id = this.#deps.ids.next('css');
    const sandbox = req.sandbox === true;
    const evidence: Record<string, SourceEvidence> = {};
    const sources: SourceRecord[] = [];
    for (const q of queried) {
      const { source, result } = q;
      const records = await this.#records(tx, tenantId, q, now);
      const coverage = computeCoverage({
        principalApproved: true,
        scope: {
          state: scopeState(plan.scopeResolution),
          ...(source.adapter !== undefined && source.binding !== null && source.bound === null
            ? { unmappedForSource: true }
            : {}),
        },
        adapter: {
          kind: source.adapter?.kind ?? 'AUTHORITATIVE',
          supportsCompletenessAssertion:
            source.adapter?.capabilities.supportsCompletenessAssertion ?? false,
        },
        result,
        verification: { unverifiable: 0, limitExceeded: false },
      });
      const checkedAt = result?.checkedAt ?? now;
      const freshUntil =
        source.maxAgeSeconds === undefined
          ? undefined
          : sourceFreshUntil(checkedAt, source.maxAgeSeconds);
      evidence[source.key] = {
        sourceKey: source.key,
        system: systemOf(source.declaration?.objectType),
        accessContext: principal.accessContext,
        checkedAt,
        coverage: coverage.coverage,
        reasons: coverage.reasons,
        freshUntil: freshUntil ?? null,
        unverifiableCandidates: 0,
        records,
      };
      const binding = source.binding;
      sources.push({
        sourceKey: source.key,
        role: source.role,
        adapterRef: source.adapterRef,
        coverage: coverage.coverage,
        reasons: [...coverage.reasons],
        declaredScope: {
          ...(binding === null ? {} : { templateRef: binding.jqlTemplateRef }),
          projectIds: binding === null ? [] : [...(result?.projectIds ?? binding.projectIds)],
          ...(source.bound === null ? {} : { boundValuesHash: sha256Canonical(source.bound) }),
          ...(binding === null ? {} : { fieldMappingVersion: binding.domainFieldMappingsRef }),
        },
        accessContext: principal.accessContext,
        checkedAt,
        ...(source.maxAgeSeconds === undefined ? {} : { maxAgeSeconds: source.maxAgeSeconds }),
        ...(freshUntil === undefined ? {} : { freshUntil }),
        durationMs: result?.durationMs ?? 0,
        recordsReturned: result?.completeness.recordsReturned ?? 0,
        truncated: result?.completeness.truncated ?? false,
        ...(result?.completeness.truncationReason === undefined
          ? {}
          : { truncationReason: result.completeness.truncationReason }),
        ...(result === null ? {} : { callPath: result.callPath }),
        live: source.adapter?.capabilities.live ?? false,
        adapterKind: source.adapter?.kind ?? 'AUTHORITATIVE',
        outcome: result?.outcome ?? 'NOT_QUERIED',
        principalRef: principal.principalRef,
        pagesFetched: result?.completeness.pagesFetched ?? 0,
        unsupportedFields: result?.unsupportedFields ?? [],
        missingScopes: result?.missingScopes ?? [],
        ...(result?.queryFingerprint === undefined
          ? {}
          : { queryFingerprint: result.queryFingerprint }),
        ...(result?.upstreamQueryId === undefined
          ? {}
          : { upstreamQueryId: result.upstreamQueryId }),
        defaultApplied: false,
        observed: observedOf(records),
      });
    }

    const facts: SnapshotBuildInput['facts'][number][] = [];
    let profile: ContextProfileV1['ref'] | null = null;
    for (const fact of plan.contract.facts) {
      const schema = await this.#deps.registry.getFactSchema(tx, tenantId, fact.schemaRef);
      if (schema === null) {
        throw new KernelInvariantError(
          'context.schema_missing',
          `the contract's schema ${fact.schemaRef} is not registered`,
        );
      }
      const rules = this.#rulesFor(fact.schemaRef);
      profile ??= rules.profile;
      const defaults = fact.required ? undefined : defaultsOf(plan.contract, fact.name);
      const evaluation = evaluateFact({
        schema,
        rules: rules.rules,
        sources: evidence,
        scope: plan.scopeResolution,
        scopeVersion: req.scope.kind === 'QUALIFICATION_SCOPE' ? req.scope.scopeVersionId : null,
        snapshotId: id,
        factName: fact.name,
        required: fact.required,
        now,
        ...(defaults === undefined ? {} : { defaults }),
      });
      facts.push({
        name: fact.name,
        schemaRef: fact.schemaRef,
        required: fact.required,
        evaluation,
      });
    }

    const ages = plan.sources.flatMap((s) =>
      s.maxAgeSeconds === undefined ? [] : [s.maxAgeSeconds],
    );
    const dataOrigin: DataOrigin = sandbox ? 'SANDBOX' : (req.dataOrigin ?? 'LIVE');
    const built = buildSnapshot({
      id,
      purpose: 'CHECKPOINT',
      checkpoint: req.checkpoint,
      ...(req.runId === undefined ? {} : { runId: req.runId }),
      contract: {
        id: plan.stored.id,
        ref: plan.stored.ref,
        hash: plan.stored.hash,
        version: plan.stored.version,
        policy: {
          onIncomplete: plan.contract.onIncomplete,
          onConflict: plan.contract.onConflict,
          onStale: plan.contract.onStale,
        },
        maxAgeSeconds:
          plan.contract.freshness.maxAgeSeconds ?? (ages.length > 0 ? Math.min(...ages) : 86_400),
      },
      scope: { ref: req.scope, hash: plan.scopeHash, resolution: plan.scopeResolution },
      evaluation: { ...principal, evaluationTime: now },
      facts,
      sources,
      versions: {
        adapters: Object.fromEntries(plan.sources.map((s) => [s.adapterRef, s.adapterRef])),
        graphQueries: {},
        fieldMappings: Object.fromEntries(
          plan.sources.flatMap((s) =>
            s.binding === null ? [] : [[s.key, s.binding.domainFieldMappingsRef]],
          ),
        ),
        relmap: null,
        profile,
        deriverEngine: DERIVER_ENGINE_VERSION,
      },
      discovery: {
        attempted: false,
        batches: [],
        candidateCount: 0,
        verifiedCount: 0,
        unverifiableCount: 0,
        outcome: 'DISABLED',
        live: !sandbox,
      },
      previous: plan.previous,
      live: !sandbox && dataOrigin === 'LIVE',
      sandbox,
      dataOrigin,
      ...(req.namespace === undefined ? {} : { namespace: req.namespace }),
      correlationId: ctx.correlationId,
      createdAt: now,
    });
    return this.#deps.writer.write(tx, tenantId, built);
  }
}
