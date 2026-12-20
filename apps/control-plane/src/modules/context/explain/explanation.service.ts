import { EXPLANATION_NOTICES, PermissionFilteredExplanation } from '@procedureos/contracts';
import type {
  AuthorizationService,
  CanonicalKey,
  Clock,
  AuthzFacts,
  ContextSnapshot,
  DisclosureLevel,
  ExplainedExclusion,
  ExplainedFact,
  ExplanationChain,
  ExecutionFacts,
  ExplanationNotice,
  FactFieldValue,
  JsonValue,
  TenantId,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import { DomainRejection, KernelError, KernelInvariantError } from '@procedureos/kernel';
import type { Database } from '@procedureos/kernel';
import { displayCoverage } from '../domain/coverage.js';
import { readSnapshot } from '../infra/snapshot-repository.js';
import type {
  DecisionChainView,
  DecisionId,
  DecisionRecordReader,
  DecisionTraceView,
} from '../ports/decision-record-reader.port.js';
import type { ViewerAccess, ViewerObject } from '../ports/viewer-access.port.js';

export type ExplanationServiceDeps = {
  readonly db: Pick<Database, 'withTenantTx'>;
  readonly clock: Clock;
  readonly authz: Pick<AuthorizationService, 'authorize'>;
  readonly decisions: DecisionRecordReader;
  readonly viewer: ViewerAccess;
  /**
   * S10's run facts (owners, participants), so a participant-scoped `execution.read` grant is
   * judged against the decision's own run. Without them only a tenant-wide grant admits.
   */
  readonly runs?: {
    executionFacts(tx: Tx, tenantId: TenantId, runId: string): Promise<ExecutionFacts | null>;
  };
};

const MESSAGE_KEY: Readonly<Record<DisclosureLevel, string>> = {
  FULL: 'pos.context.explanation.full',
  PARTIAL: 'pos.context.explanation.partial',
  ACTION_ONLY: 'pos.context.explanation.actionOnly',
};

type Field = {
  readonly path: string;
  readonly state: ContextSnapshot['state'];
  readonly value: FactFieldValue;
};

function fieldsOf(snapshot: ContextSnapshot, paths: readonly string[]): Field[] {
  const fields: Field[] = [];
  for (const path of paths) {
    const [fact = '', name = ''] = path.split('.');
    const f = Object.hasOwn(snapshot.facts, fact) ? snapshot.facts[fact] : undefined;
    const value = f !== undefined && Object.hasOwn(f.fields, name) ? f.fields[name] : undefined;
    if (f !== undefined && value !== undefined) fields.push({ path, state: f.state, value });
  }
  return fields;
}

const citedKeys = (field: FactFieldValue): CanonicalKey[] => [
  ...field.sourceRefs.flatMap((r) => (r.objectKey === 'none' ? [] : [r.objectKey])),
  ...field.inclusion.filter((i) => i.outcome === 'NOT_APPLICABLE').map((i) => i.objectKey),
];

/** Hidden object keys never appear in a value either (e.g. `sourceFindingIds`). */
function visibleValue(value: JsonValue | null, hidden: ReadonlySet<string>): JsonValue | null {
  if (!Array.isArray(value)) return value;
  return value.filter((v) => typeof v !== 'string' || !hidden.has(v));
}

/**
 * `getDecisionExplanation` (design §5.8, IF-18, CDR-014): obligation ← rule (with clause anchor) ←
 * facts ← coverage, re-checked as the current viewer. Disclosure is decided at source level first,
 * so a viewer without source access gets the same ACTION_ONLY payload whether or not a hidden
 * record exists (CPR-04); with source access, hidden records are omitted silently (PARTIAL). The
 * payload has a fixed key order, static notices and no counts.
 */
export class ExplanationService {
  readonly #deps: ExplanationServiceDeps;

  constructor(deps: ExplanationServiceDeps) {
    this.#deps = deps;
  }

  async getDecisionExplanation(
    ctx: TrustedContext,
    decisionId: DecisionId,
    /** The caller's read transaction; without one the service opens its own. */
    open?: Tx,
  ): Promise<PermissionFilteredExplanation> {
    const decision = await this.#deps.decisions.getDecision(ctx, decisionId, open);
    if (decision === null) throw new DomainRejection('NOT_FOUND', { reason: 'DECISION_NOT_FOUND' });
    const read = async (tx: Tx) => {
      await this.#authorize(tx, ctx, decision);
      return (await readSnapshot(tx, ctx.tenantId, decision.snapshotId))?.snapshot ?? null;
    };
    const snapshot = await (open === undefined
      ? this.#deps.db.withTenantTx(ctx, {}, read)
      : read(open));
    const notices = new Set<ExplanationNotice>([
      'SOURCES_LIMITED_TO_VIEWER_ACCESS',
      'VERIFIED_AT_WITH_TOLERANCE',
    ]);
    const now = this.#deps.clock.now();
    if (snapshot === null) notices.add('RETENTION_EXPIRED');
    else if (snapshot.sandbox) notices.add('SANDBOX_DATA');
    if (snapshot?.dataOrigin === 'SYNTHETIC') notices.add('SYNTHETIC_DATA');
    // Sample workspaces resolve context from fixtures only (judge path A1).
    if (ctx.workspace === 'SAMPLE') notices.add('SAMPLE_CONTEXT');

    const sourcesVisible =
      snapshot !== null && (await this.#sourcesVisible(ctx, snapshot, notices));
    const objects =
      snapshot !== null && sourcesVisible
        ? await this.#objects(ctx, snapshot, decision.chains, notices)
        : new Map<string, ViewerObject>();
    const chains = decision.chains.map((chain) =>
      snapshot !== null && sourcesVisible
        ? this.#chain(ctx, chain, snapshot, objects, notices)
        : actionOnly(chain),
    );
    const explanation = {
      decisionId: decision.decisionId,
      ...(decision.runId === undefined ? {} : { runId: decision.runId }),
      generatedAt: now,
      chains,
      notices: EXPLANATION_NOTICES.filter((n) => notices.has(n)),
      consistency: {
        verifiedAt: snapshot?.evaluation.checkedAt ?? now,
        toleranceSeconds: snapshot?.consistency.maxAgeSeconds ?? 0,
        atomicExternalLock: false as const,
      },
    };
    const parsed = PermissionFilteredExplanation.safeParse(explanation);
    if (!parsed.success) {
      throw new KernelInvariantError('context.explanation_invalid', 'the explanation is malformed');
    }
    return parsed.data;
  }

  /** `execution.read` on the run, `qualification.read` on a scope; a denial is NOT_FOUND (E17). */
  async #authorize(tx: Tx, ctx: TrustedContext, decision: DecisionTraceView): Promise<void> {
    const permission =
      decision.subject.kind === 'QUALIFICATION_SCOPE' ? 'qualification.read' : 'execution.read';
    let allowed: boolean;
    try {
      const facts = await this.#runFacts(tx, ctx, decision);
      if (facts === null) throw new DomainRejection('NOT_FOUND', { reason: 'DECISION_NOT_FOUND' });
      const result = await this.#deps.authz.authorize(ctx, permission, decision.subject, facts, {
        tx,
        controlled: false,
      });
      allowed = result.allowed;
    } catch (error) {
      if (error instanceof KernelError) throw error;
      throw new DomainRejection('DEPENDENCY_UNAVAILABLE', { reason: 'AUTHZ_FAILED' });
    }
    if (!allowed) throw new DomainRejection('NOT_FOUND', { reason: 'DECISION_NOT_FOUND' });
  }

  /** The run's facts for an EXECUTION subject; `undefined` without the port, `null` for no run. */
  async #runFacts(
    tx: Tx,
    ctx: TrustedContext,
    decision: DecisionTraceView,
  ): Promise<AuthzFacts | undefined | null> {
    if (decision.subject.kind !== 'EXECUTION' || this.#deps.runs === undefined) return undefined;
    const execution = await this.#deps.runs.executionFacts(tx, ctx.tenantId, decision.subject.id);
    if (execution === null) return null;
    return { kind: 'EXECUTION', execution, loadedAt: ctx.receivedAt, loadedBy: 'context' };
  }

  async #sourcesVisible(
    ctx: TrustedContext,
    snapshot: ContextSnapshot,
    notices: Set<ExplanationNotice>,
  ): Promise<boolean> {
    if (snapshot.sources.length === 0) return true;
    const access = await this.#deps.viewer.sources(
      ctx,
      snapshot.sources.map((s) => ({
        sourceKey: s.sourceKey,
        projectIds: s.declaredScope.projectIds,
      })),
    );
    const levels = snapshot.sources.map((s) => access[s.sourceKey] ?? 'HIDDEN');
    if (levels.includes('UNAVAILABLE')) notices.add('VISIBILITY_CHECK_UNAVAILABLE');
    return levels.every((l) => l === 'VISIBLE');
  }

  async #objects(
    ctx: TrustedContext,
    snapshot: ContextSnapshot,
    chains: readonly DecisionChainView[],
    notices: Set<ExplanationNotice>,
  ): Promise<Map<string, ViewerObject>> {
    const keys = [
      ...new Set(
        chains.flatMap((c) => fieldsOf(snapshot, c.factPaths).flatMap((f) => citedKeys(f.value))),
      ),
    ].sort();
    if (keys.length === 0) return new Map();
    const access = await this.#deps.viewer.objects(ctx, keys);
    const objects = new Map<string, ViewerObject>();
    for (const key of keys) {
      const object = access[key] ?? { visibility: 'HIDDEN' as const };
      if (object.visibility === 'UNAVAILABLE') notices.add('VISIBILITY_CHECK_UNAVAILABLE');
      objects.set(key, object);
    }
    return objects;
  }

  #chain(
    ctx: TrustedContext,
    chain: DecisionChainView,
    snapshot: ContextSnapshot,
    objects: ReadonlyMap<string, ViewerObject>,
    notices: Set<ExplanationNotice>,
  ): ExplanationChain {
    const visible = (key: string) => objects.get(key)?.visibility === 'VISIBLE';
    const fields = fieldsOf(snapshot, chain.factPaths);
    const cited = fields.flatMap((f) => citedKeys(f.value));
    const hidden = new Set(cited.filter((key) => !visible(key)));
    const level: DisclosureLevel = hidden.size === 0 ? 'FULL' : 'PARTIAL';
    const viewerIsEvaluator =
      (ctx.principal.type === 'USER' || ctx.principal.type === 'AGENT_ON_BEHALF_OF_USER') &&
      ctx.principal.accountId === snapshot.evaluation.principalRef;
    // Discovery ran but was not used: facts stand on the direct source reads alone.
    const fallback = snapshot.discovery.attempted && snapshot.discovery.outcome !== 'USED';

    const facts: ExplainedFact[] = fields.map(({ path, state, value: field }) => {
      const sourceKeys = new Set(field.sourceRefs.map((r) => r.sourceKey));
      const coverage = snapshot.sources.filter(
        (s) => sourceKeys.size === 0 || sourceKeys.has(s.sourceKey),
      );
      const usedFallback = fallback && field.discoveryMethods.length === 0 && field.value !== null;
      if (usedFallback) notices.add('DIRECT_SOURCE_FALLBACK');
      return {
        path,
        value: visibleValue(field.value, hidden),
        state,
        provenanceClass: field.provenanceClass,
        graphAttributed: field.graphAttributed,
        ...(usedFallback ? { fallbackLabel: 'DIRECT_SOURCE_FALLBACK' as const } : {}),
        sources: field.sourceRefs
          .filter((r) => r.objectKey !== 'none' && visible(r.objectKey))
          .map((r) => {
            const o = objects.get(r.objectKey);
            return {
              objectKey: r.objectKey as CanonicalKey,
              ...(o?.displayKey === undefined ? {} : { displayKey: o.displayKey }),
              ...(o?.title === undefined ? {} : { title: o.title }),
              ...(o?.url === undefined ? {} : { url: o.url }),
              version: r.version,
              checkedAt: r.retrievedAt,
            };
          }),
        coverage: coverage.map((s) => ({
          sourceKey: s.sourceKey,
          coverage: displayCoverage(s.coverage, s.reasons, viewerIsEvaluator),
          checkedAt: s.checkedAt,
          ...(s.maxAgeSeconds === undefined ? {} : { maxAgeSeconds: s.maxAgeSeconds }),
        })),
      };
    });
    const exclusions = new Map<string, ExplainedExclusion>();
    for (const { value: field } of fields) {
      for (const i of field.inclusion) {
        if (
          i.outcome !== 'NOT_APPLICABLE' ||
          !visible(i.objectKey) ||
          exclusions.has(i.objectKey)
        ) {
          continue;
        }
        const displayKey = objects.get(i.objectKey)?.displayKey;
        exclusions.set(i.objectKey, {
          objectKey: i.objectKey,
          ...(displayKey === undefined ? {} : { displayKey }),
          reasons: [...i.reasons],
        });
      }
    }
    return {
      disclosureLevel: level,
      obligation: chain.obligation,
      rule: chain.rule,
      facts,
      exclusions: [...exclusions.values()],
      safeMessageKey: MESSAGE_KEY[level],
    };
  }
}

function actionOnly(chain: DecisionChainView): ExplanationChain {
  return {
    disclosureLevel: 'ACTION_ONLY',
    obligation: chain.obligation,
    rule: chain.rule,
    facts: [],
    exclusions: [],
    safeMessageKey: MESSAGE_KEY.ACTION_ONLY,
  };
}
