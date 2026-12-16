import { sha256Canonical, type Sha256 } from '@procedureos/contracts';
import {
  buildTypeScope,
  compileExpression,
  hasErrors,
  MAX_DIAGNOSTICS,
  parsePdl,
  sortDiagnostics,
  toDiagnostic,
  validatePdlSchema,
  type Diagnostic,
  type IRExpr,
  type SourceMap,
  type TypeScope,
} from '@procedureos/pdl';
import { analyzeDecisions, type DecisionSummary } from '../analyses/decisions.js';
import { analyzeRuleSet, type RuleGuards } from '../analyses/rule-sets.js';
import { buildCfg, type Cfg } from '../cfg/graph.js';
import { compilerDiagnostic } from '../diagnostics.js';
import { normalize, type NormalizedProcedure } from '../normalize/normalize.js';
import { collectReferences, type ReferenceRequest } from '../resolve/collect-references.js';
import type { ResolutionEnvironment } from '../resolve/environment.js';
import { resolveReferences, type Resolution } from '../resolve/resolve.js';
import { partialDocument, type PartialDocument } from './partial.js';

/** Pipeline orchestration (design §5.1, §5.2; T06-017). */

export type CompilerOptions = {
  readonly purpose: 'DRAFT' | 'PUBLICATION' | 'PREVIEW';
  readonly features: readonly string[];
  readonly strictness: 'STANDARD' | 'PUBLICATION';
  readonly messageLocale?: string;
};

export type StageName =
  'parse' | 'schema' | 'normalize' | 'resolve' | 'typecheck' | 'cfg' | 'decisions';

/** Optional observer, e.g. for stage timings; the pure pipeline reads no clock itself. */
export type CompileHooks = {
  readonly onStage?: (stage: StageName, phase: 'start' | 'end') => void;
};

export type CompilationStatus = 'SUCCEEDED' | 'FAILED';

/** Everything later stages and the IR emitter need. */
export type CompileState = {
  readonly text: string;
  readonly value?: unknown;
  readonly sourceMap?: SourceMap;
  readonly sourceHash?: Sha256;
  readonly partial?: PartialDocument;
  readonly model?: NormalizedProcedure;
  readonly references?: ReferenceRequest;
  readonly resolution?: Resolution;
  readonly scope?: TypeScope;
  /** Type-checked transition guards by edge ID; null when the guard has errors. */
  readonly edgeGuards: ReadonlyMap<string, IRExpr | null>;
  readonly ruleGuards: RuleGuards;
  readonly cfg?: Cfg;
  readonly decisions: readonly DecisionSummary[];
  readonly skipped: readonly string[];
};

export type CompileOutput = {
  readonly status: CompilationStatus;
  readonly diagnostics: readonly Diagnostic[];
  readonly diagnosticsTotal: number;
  readonly hashes: { readonly sourceHash: Sha256 | null };
  readonly optionsHash: Sha256;
  readonly analysisSummary: {
    readonly decisions: readonly DecisionSummary[];
    readonly skipped: readonly string[];
  };
  readonly state: CompileState;
};

type StageResult = { readonly state: CompileState; readonly diagnostics: readonly Diagnostic[] };
type Stage = (
  state: CompileState,
  env: ResolutionEnvironment,
  options: CompilerOptions,
) => StageResult;

const skip = (
  state: CompileState,
  analysis: string,
  reason: string,
  pointer = '',
): StageResult => ({
  state: { ...state, skipped: [...state.skipped, analysis] },
  diagnostics: [
    compilerDiagnostic('ANALYSIS_SKIPPED', { pointer, range: null, params: { analysis, reason } }),
  ],
});

const parseStage: Stage = (state) => {
  const parsed = parsePdl(state.text);
  if (!parsed.ok)
    return { state: { ...state, sourceMap: parsed.sourceMap }, diagnostics: parsed.diagnostics };
  return {
    state: {
      ...state,
      value: parsed.value,
      sourceMap: parsed.sourceMap,
      sourceHash: parsed.sourceHash,
    },
    diagnostics: parsed.diagnostics,
  };
};

const schemaStage: Stage = (state) => {
  if (state.value === undefined) return { state, diagnostics: [] };
  const result = validatePdlSchema(state.value, state.sourceMap, { mode: 'FULL' });
  if (result.ok) {
    const indexes = (list: readonly unknown[] | undefined) => (list ?? []).map((_, i) => i);
    const document = result.document as PartialDocument['document'];
    const partial: PartialDocument = {
      document,
      indexes: {
        steps: indexes(document.steps),
        transitions: indexes(document.transitions),
        rules: indexes(document.decisionRules?.rules),
      },
      excludedNodeIds: new Set(),
      incompleteNodeIds: new Set(),
      otherwiseMissing: false,
    };
    return { state: { ...state, partial }, diagnostics: result.diagnostics };
  }
  const partial = partialDocument(state.value, result.invalidPointers);
  if (partial === null) {
    const skipped = skip(state, 'graph', 'no schema-valid procedure remains');
    return { state: skipped.state, diagnostics: [...result.diagnostics, ...skipped.diagnostics] };
  }
  return { state: { ...state, partial }, diagnostics: result.diagnostics };
};

const normalizeStage: Stage = (state) =>
  state.partial === undefined
    ? { state, diagnostics: [] }
    : { state: { ...state, model: normalize(state.partial) }, diagnostics: [] };

const resolveStage: Stage = (state, env) => {
  if (state.model === undefined) return { state, diagnostics: [] };
  const references = collectReferences(state.model.document);
  const resolution = resolveReferences(state.model.document, references, env, state.sourceMap);
  return { state: { ...state, references, resolution }, diagnostics: resolution.diagnostics };
};

const typecheckStage: Stage = (state) => {
  const { model, resolution, sourceMap } = state;
  if (model === undefined || resolution === undefined) return { state, diagnostics: [] };
  const scope = buildTypeScope(model.document, resolution.lookups);
  const diagnostics: Diagnostic[] = [];
  const check = (src: string, pointer: string, ids: { edgeId?: string; ruleId?: string }) => {
    const result = compileExpression(src, scope, 'GUARD');
    for (const d of result.diagnostics) {
      diagnostics.push(
        toDiagnostic(d, { pointer, ...(sourceMap === undefined ? {} : { sourceMap }), ...ids }),
      );
    }
    return result.expr ?? null;
  };
  const edgeGuards = new Map<string, IRExpr | null>();
  for (const edge of model.edges) {
    if (edge.when !== null)
      edgeGuards.set(edge.id, check(edge.when, `${edge.pointer}/when`, { edgeId: edge.id }));
  }
  const ruleGuards = new Map<string, { when: IRExpr | null; appliesTo: IRExpr | null }>();
  for (const rule of model.decisionRules?.rules ?? []) {
    const ids = { ruleId: rule.id };
    ruleGuards.set(rule.id, {
      when: check(rule.when, `${rule.pointer}/when`, ids),
      appliesTo:
        rule.appliesToWhen === null
          ? null
          : check(rule.appliesToWhen, `${rule.pointer}/appliesTo/when`, ids),
    });
  }
  return { state: { ...state, scope, edgeGuards, ruleGuards }, diagnostics };
};

const cfgStage: Stage = (state) => {
  if (state.model === undefined) return { state, diagnostics: [] };
  const { cfg, diagnostics } = buildCfg(state.model, state.sourceMap);
  return { state: { ...state, cfg }, diagnostics };
};

const decisionsStage: Stage = (state) => {
  const { model, cfg, scope, resolution } = state;
  if (model === undefined || cfg === undefined || scope === undefined || resolution === undefined) {
    return { state, diagnostics: [] };
  }
  const context = {
    cfg,
    guards: state.edgeGuards,
    scope,
    seed: state.sourceHash ?? sha256Canonical(state.text),
    ...(state.sourceMap === undefined ? {} : { sourceMap: state.sourceMap }),
  };
  const decisions = analyzeDecisions(context);
  const schemaClasses = model.decisionRules
    ? resolution.routeClasses(model.decisionRules.outputType)
    : {};
  const rules = analyzeRuleSet(model, state.ruleGuards, schemaClasses, context);
  return {
    state: { ...state, decisions: decisions.summaries },
    diagnostics: [...decisions.diagnostics, ...rules],
  };
};

const STAGES: readonly (readonly [StageName, Stage])[] = [
  ['parse', parseStage],
  ['schema', schemaStage],
  ['normalize', normalizeStage],
  ['resolve', resolveStage],
  ['typecheck', typecheckStage],
  ['cfg', cfgStage],
  ['decisions', decisionsStage],
];

/** Hash of the options that change semantics (S06-DR-056); the message locale does not. */
export function optionsHash(options: CompilerOptions): Sha256 {
  return sha256Canonical({
    purpose: options.purpose,
    features: [...options.features].sort(),
    strictness: options.strictness,
  });
}

/**
 * Compiles PDL text against a resolution environment. Pure and deterministic: diagnostics are
 * sorted with the PDL order and capped at {@link MAX_DIAGNOSTICS}; status is FAILED when any
 * ERROR remains (design §5.2).
 */
export function compile(
  input: { readonly text: string },
  env: ResolutionEnvironment,
  options: CompilerOptions,
  hooks: CompileHooks = {},
): CompileOutput {
  let state: CompileState = {
    text: input.text,
    edgeGuards: new Map(),
    ruleGuards: new Map(),
    decisions: [],
    skipped: [],
  };
  const all: Diagnostic[] = [];
  for (const [name, stage] of STAGES) {
    hooks.onStage?.(name, 'start');
    const result = stage(state, env, options);
    hooks.onStage?.(name, 'end');
    state = result.state;
    all.push(...result.diagnostics);
  }
  const sorted = sortDiagnostics(all);
  return {
    status: hasErrors(sorted) ? 'FAILED' : 'SUCCEEDED',
    diagnostics: sorted.slice(0, MAX_DIAGNOSTICS),
    diagnosticsTotal: sorted.length,
    hashes: { sourceHash: state.sourceHash ?? null },
    optionsHash: optionsHash(options),
    analysisSummary: { decisions: state.decisions, skipped: state.skipped },
    state,
  };
}
