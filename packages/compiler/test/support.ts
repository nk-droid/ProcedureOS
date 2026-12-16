import { sha256Of, type Sha256 } from '@procedureos/contracts';
import {
  compile,
  EMPTY_ENVIRONMENT,
  type CompileOutput,
  type ResolutionEnvironment,
} from '../src/index.js';

/** A minimal supplier-qualification procedure modelled on SRS §8.5 (FULL mode). */
export function procedure(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: '1.1',
    key: 'manufacturing.scoped-supplier-qualification',
    releaseVersion: '1.0.0',
    name: 'Scoped Supplier Qualification',
    description: 'Qualifies a supplier for one component revision.',
    domain: 'manufacturing',
    inputs: {
      supplierId: { type: 'string', required: true },
      declaredCriticality: {
        type: 'enum',
        values: ['low', 'medium', 'high', 'critical'],
        required: true,
      },
    },
    evaluationContext: {
      evaluationTime: { type: 'datetime_utc', source: 'trusted_runtime_per_evaluation' },
      retryAndReplay: 'reuse_recorded_evaluation_time',
    },
    contextContract: {
      version: '1.0.0',
      authoritativeRecords: 'adapter:jira-scoped-quality@1.0.0',
      identityMapping: 'reviewed_stable_ids',
      requiredSources: ['qualityFindingRegister'],
      requiredFacts: ['scopeResolved', 'applicableUnresolvedFinding', 'nonWaivableBlocker'],
      requiredCoverage: 'COMPLETE_WITHIN_DECLARED_SCOPE',
      maxAgeSeconds: 120,
      onIncomplete: 'context_review_and_hold',
      onConflict: 'context_review_and_hold',
      noResultsMeansClear: false,
      negativeFactRule: 'approved_coverage_and_source_verification',
    },
    revalidationCheckpoints: ['run_start'],
    onMaterialContextChange: {
      action: 'hold_affected_controlled_transition',
      retainPriorEvidenceAndDecisions: true,
      replan: 'authorized_policy_disposition',
    },
    contextFacts: {
      qualityContext: {
        type: 'schema:scoped-quality-context@1.0.0',
        fields: {
          state: { type: 'enum', values: ['known', 'unknown', 'stale', 'conflict'] },
          scopeResolved: { type: 'nullable_boolean' },
          applicableUnresolvedFinding: { type: 'nullable_boolean' },
          nonWaivableBlocker: { type: 'nullable_boolean' },
        },
      },
    },
    decisionRules: {
      evaluation: 'first_match_in_declared_order',
      provenance: 'source-clause:quality-context-and-qualification',
      routeClasses: {
        CONTEXT_REVIEW: 'review',
        HOLD: 'hold',
        ENHANCED: 'proceed',
        STANDARD: 'proceed',
      },
      rules: [
        {
          id: 'unresolvedContext',
          when: "qualityContext.state != 'known' or qualityContext.scopeResolved != true",
          route: 'CONTEXT_REVIEW',
          permittedDispositions: [],
        },
        {
          id: 'nonWaivableQualityBlock',
          when: 'qualityContext.nonWaivableBlocker == true',
          route: 'HOLD',
          permittedDispositions: [],
        },
        {
          id: 'applicableQualityRisk',
          when: 'qualityContext.applicableUnresolvedFinding == true',
          route: 'ENHANCED',
          permittedDispositions: ['QUALIFIED_WITH_RESTRICTIONS'],
        },
        {
          id: 'verifiedOrdinaryContext',
          when: 'qualityContext.applicableUnresolvedFinding == false and qualityContext.nonWaivableBlocker == false',
          route: 'STANDARD',
          permittedDispositions: ['QUALIFIED'],
        },
      ],
      otherwise: { route: 'CONTEXT_REVIEW', permittedDispositions: [] },
      output: {
        name: 'qualityDecision',
        type: 'schema:qualification-route@1.0.0',
        fields: ['route', 'permittedDispositions'],
      },
    },
    steps: [
      { id: 'start', type: 'start', name: 'Start' },
      { id: 'triage', type: 'decision', name: 'Triage', evaluation: 'exclusive' },
      { id: 'route', type: 'decision', name: 'Route', evaluate: 'decisionRules' },
      { id: 'standard', type: 'end', name: 'Qualified', outcome: 'success' },
      { id: 'enhanced', type: 'end', name: 'Restricted', outcome: 'success' },
      { id: 'review', type: 'end', name: 'Context review', outcome: 'exception' },
      { id: 'held', type: 'end', name: 'Held', outcome: 'exception' },
    ],
    transitions: [
      { id: 't01', from: 'start', to: 'triage' },
      {
        id: 't02',
        from: 'triage',
        to: 'route',
        when: "inputs.declaredCriticality in ['high', 'critical']",
      },
      {
        id: 't03',
        from: 'triage',
        to: 'route',
        when: "inputs.declaredCriticality in ['low', 'medium']",
      },
      { id: 't04', from: 'route', to: 'review', on: 'ROUTE:CONTEXT_REVIEW' },
      { id: 't05', from: 'route', to: 'held', on: 'ROUTE:HOLD' },
      { id: 't06', from: 'route', to: 'enhanced', on: 'ROUTE:ENHANCED' },
      { id: 't07', from: 'route', to: 'standard', on: 'ROUTE:STANDARD' },
    ],
    completion: {
      requireAllApplicableExecutionGateObligations: true,
      exceptionGrantsQualification: false,
    },
    ...overrides,
  };
}

/** A stable content hash for fixtures. */
export function hash(label: string): Sha256 {
  return sha256Of(label);
}

/** Resolves the fact and output schemas the procedure references. */
export const ENVIRONMENT: ResolutionEnvironment = {
  ...EMPTY_ENVIRONMENT,
  factSchemas: {
    'schema:scoped-quality-context@1.0.0': {
      hash: hash('1'),
      content: {
        fields: {
          scopeResolved: { type: 'nullable_boolean' },
          applicableUnresolvedFinding: { type: 'nullable_boolean' },
          nonWaivableBlocker: { type: 'nullable_boolean' },
        },
      },
    },
    'schema:qualification-route@1.0.0': {
      hash: hash('2'),
      content: { fields: { route: { type: 'string' } } },
    },
  },
};

export const OPTIONS = { purpose: 'DRAFT', features: [], strictness: 'STANDARD' } as const;

export function compileDoc(
  document: Record<string, unknown>,
  env: ResolutionEnvironment = ENVIRONMENT,
): CompileOutput {
  return compile({ text: JSON.stringify(document) }, env, OPTIONS);
}

export function codes(output: CompileOutput): string[] {
  return output.diagnostics.map((d) => d.code);
}

/** Shallow edits of the procedure's lists. */
export function withEdges(edges: readonly Record<string, unknown>[]): Record<string, unknown> {
  return procedure({ transitions: edges });
}

type Item = Record<string, unknown>;

export const CONTAINMENT = 'evidence:scoped-containment@1.0.0';

/** An inline evidence contract for containment records. */
export function containmentContract(methods: string[] = ['HUMAN_ATTESTED'], verifiers?: string[]) {
  return {
    key: 'scoped-containment',
    version: '1.0.0',
    title: 'Containment record',
    evidenceTypes: ['document_reference'],
    fields: { summary: { type: 'string' } },
    acceptableVerificationMethods: methods,
    ...(verifiers === undefined ? {} : { verifiers }),
    applicability: { scopeDimensions: [], subjectRevisionRequired: false },
  };
}

/**
 * The reference procedure with the SRS §8.5 containment obligation: the ENHANCED route activates
 * `containment`, satisfied by collecting containment evidence before the restricted end.
 */
export function qualification(overrides: Item = {}): Item {
  const base = procedure();
  const rules = base['decisionRules'] as Item;
  return {
    ...base,
    evidenceContracts: [containmentContract()],
    obligations: {
      containment: {
        applicability: 'activated_by_rule',
        node: 'collectContainment',
        evidenceContract: CONTAINMENT,
      },
    },
    decisionRules: {
      ...rules,
      rules: (rules['rules'] as Item[]).map((rule) =>
        rule['id'] === 'applicableQualityRisk' ? { ...rule, activate: ['containment'] } : rule,
      ),
    },
    steps: [
      ...(base['steps'] as Item[]),
      {
        id: 'collectContainment',
        type: 'evidence_collection',
        name: 'Collect containment',
        assignment: { role: 'quality' },
        evidence: [{ contract: CONTAINMENT, requiredWhen: { obligation: 'containment' } }],
      },
    ],
    transitions: [
      ...(base['transitions'] as Item[]).map((edge) =>
        edge['id'] === 't06' ? { ...edge, to: 'collectContainment' } : edge,
      ),
      { id: 't08', from: 'collectContainment', to: 'enhanced', on: 'COMPLETED' },
      { id: 't09', from: 'collectContainment', to: 'held', on: 'FAILED' },
    ],
    ...overrides,
  };
}
