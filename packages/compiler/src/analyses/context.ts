import type { Diagnostic, RangeResolver } from '@procedureos/pdl';
import { compilerDiagnostic } from '../diagnostics.js';
import type { NormalizedProcedure } from '../normalize/normalize.js';
import type { CompiledExpressions } from '../pipeline/expressions.js';
import type { Resolution } from '../resolve/resolve.js';

/**
 * Context-contract analyses (SRS §8.7, CDR-019, T06-026): permitted sources, freshness, the
 * negative-fact rule, revalidation checkpoints, rule provenance and unused contracts. Unknown
 * outcomes are checked with the rule set (T06-021).
 */

/** The fields the analyses read from an inline or a resolved (`ref`) contract. */
export type ContractView = {
  readonly pointer: string;
  readonly requiredSources: readonly string[];
  readonly optionalSources: readonly string[];
  readonly prohibitedSources: readonly string[];
  readonly requiredFacts: readonly string[];
  readonly maxAgeSeconds: number | null;
  readonly noResultsMeansClear: unknown;
  readonly negativeFactRule: unknown;
};

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : [];
}

/** Null when no contract is declared or a referenced one is unresolved (reported elsewhere). */
export function contractView(
  model: NormalizedProcedure,
  resolution: Resolution,
): ContractView | null {
  const declared = model.document.contextContract;
  if (declared === undefined) return null;
  const content: unknown = 'ref' in declared ? resolution.entry(declared.ref)?.content : declared;
  if (!isRecord(content)) return null;
  const maxAge = content['maxAgeSeconds'];
  return {
    pointer: '/contextContract',
    requiredSources: strings(content['requiredSources']),
    optionalSources: strings(content['optionalSources']),
    prohibitedSources: strings(content['prohibitedSources']),
    requiredFacts: strings(content['requiredFacts']),
    maxAgeSeconds: typeof maxAge === 'number' ? maxAge : null,
    noResultsMeansClear: content['noResultsMeansClear'],
    negativeFactRule: content['negativeFactRule'],
  };
}

/** Checkpoints CDR-011 requires: run start, controlled approvals and the qualification decision. */
function requiredCheckpoints(model: NormalizedProcedure): string[] {
  const required = ['run_start'];
  if (model.nodes.some((node) => node.type === 'approval' && node.controlled)) {
    required.push('controlled_approval');
  }
  if (model.document.decisionAuthority !== undefined) required.push('qualification_decision');
  return required;
}

export function analyzeContext(
  model: NormalizedProcedure,
  resolution: Resolution,
  expressions: CompiledExpressions,
  sourceMap?: RangeResolver,
): Diagnostic[] {
  const view = contractView(model, resolution);
  if (view === null) return [];
  const diagnostics: Diagnostic[] = [];
  const at = (pointer: string) => ({ pointer, ...(sourceMap === undefined ? {} : { sourceMap }) });
  const document = model.document;
  const facts = Object.entries(document.contextFacts ?? {});

  const used = [...expressions.byPointer.values()].some(
    (expr) => expr !== null && expr.contextRefs.length > 0,
  );
  if (!used) {
    diagnostics.push(compilerDiagnostic('CONTEXT_CONTRACT_UNUSED', at(view.pointer)));
  }

  const permitted = new Set([...view.requiredSources, ...view.optionalSources]);
  const prohibited = new Set(view.prohibitedSources);
  for (const [root, fact] of facts) {
    (fact.sources ?? []).forEach((source, index) => {
      if (permitted.has(source) && !prohibited.has(source)) return;
      diagnostics.push(
        compilerDiagnostic('CONTEXT_SOURCE_UNSUPPORTED', {
          ...at(`/contextFacts/${root}/sources/${String(index)}`),
          params: { fact: root, source, permitted: [...permitted].sort().join(', ') || 'none' },
        }),
      );
    });
  }

  if (view.maxAgeSeconds === null) {
    const qualified = (path: string) => (path.includes('.') ? path.split('.')[0] : undefined);
    for (const [root, fact] of facts) {
      const required = view.requiredFacts.some(
        (path) => qualified(path) === root || Object.hasOwn(fact.fields, path),
      );
      if (!required || fact.maxAgeSeconds !== undefined) continue;
      diagnostics.push(
        compilerDiagnostic('CONTEXT_FRESHNESS_UNSPECIFIED', {
          ...at(`/contextFacts/${root}`),
          params: { fact: root },
        }),
      );
    }
  }

  if (
    view.noResultsMeansClear !== false ||
    view.negativeFactRule !== 'approved_coverage_and_source_verification'
  ) {
    diagnostics.push(compilerDiagnostic('NEGATIVE_FACT_RULE_MISSING', at(view.pointer)));
  }

  const declared = new Set<string>(
    (document.revalidationCheckpoints ?? []).map((entry) =>
      typeof entry === 'string' ? entry : entry.checkpoint,
    ),
  );
  const listed = document.revalidationCheckpoints !== undefined;
  for (const checkpoint of requiredCheckpoints(model)) {
    if (declared.has(checkpoint)) continue;
    diagnostics.push(
      compilerDiagnostic('REVALIDATION_CHECKPOINT_MISSING', {
        ...at(listed ? '/revalidationCheckpoints' : ''),
        params: { checkpoint },
        fixEdits: [
          listed
            ? { pointer: '/revalidationCheckpoints/-', op: 'add', value: checkpoint }
            : { pointer: '/revalidationCheckpoints', op: 'add', value: [checkpoint] },
        ],
      }),
    );
  }

  const rules = document.decisionRules;
  if (rules !== undefined && rules.provenance === undefined) {
    for (const rule of model.decisionRules?.rules ?? []) {
      const source = rules.rules.find((r) => r.id === rule.id);
      if (source === undefined || source.provenance !== undefined) continue;
      if (source.rationale !== undefined) continue;
      diagnostics.push(
        compilerDiagnostic('RULE_PROVENANCE_MISSING', {
          ...at(rule.pointer),
          params: { rule: rule.id },
          ruleId: rule.id,
        }),
      );
    }
  }
  return diagnostics;
}
