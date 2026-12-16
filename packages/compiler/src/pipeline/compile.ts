import { sha256Canonical, type Sha256 } from '@procedureos/contracts';
import {
  buildTypeScope,
  hasErrors,
  MAX_DIAGNOSTICS,
  parsePdl,
  sortDiagnostics,
  validatePdlSchema,
  type Diagnostic,
  type SourceMap,
  type TypeScope,
} from '@procedureos/pdl';
import { analyzeContext, contractView } from '../analyses/context.js';
import { analyzeDataflow } from '../analyses/dataflow.js';
import { analyzeDecisions, type DecisionSummary } from '../analyses/decisions.js';
import { analyzeEvidence } from '../analyses/evidence.js';
import { analyzeObligations } from '../analyses/obligations.js';
import { analyzeRuleSet } from '../analyses/rule-sets.js';
import { analyzeStructure } from '../analyses/structural.js';
import { buildCfg, type Cfg } from '../cfg/graph.js';
import { compilerDiagnostic, SEMANTIC_BOUNDARY_NOTICE } from '../diagnostics.js';
import { emitIR } from '../ir/emit.js';
import type { IRProvenanceEntry, ProcedureIR } from '../ir/ir.schema.js';
import { analyzeProvenance } from '../ir/provenance.js';
import { normalize, qualifyFacts, type NormalizedProcedure } from '../normalize/normalize.js';
import { collectReferences, type ReferenceRequest } from '../resolve/collect-references.js';
import type { ResolutionEnvironment } from '../resolve/environment.js';
import { resolveReferences, type Resolution } from '../resolve/resolve.js';
import { compileExpressions, NO_EXPRESSIONS, type CompiledExpressions } from './expressions.js';
import { partialDocument, type PartialDocument } from './partial.js';

/** Pipeline orchestration (design §5.1, §5.2; T06-017). */

export type CompilerOptions = {
  readonly purpose: 'DRAFT' | 'PUBLICATION' | 'PREVIEW';
  readonly features: readonly string[];
  readonly strictness: 'STANDARD' | 'PUBLICATION';
  readonly messageLocale?: string;
};

export type StageName =
  | 'parse'
  | 'schema'
  | 'normalize'
  | 'resolve'
  | 'typecheck'
  | 'cfg'
  | 'structure'
  | 'dataflow'
  | 'decisions'
  | 'policy'
  | 'context'
  | 'ir';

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
  readonly provenance?: readonly IRProvenanceEntry[];
  readonly scope?: TypeScope;
  /** Type-checked expressions; null entries have errors. */
  readonly expressions: CompiledExpressions;
  readonly cfg?: Cfg;
  readonly decisions: readonly DecisionSummary[];
  readonly skipped: readonly string[];
};

export type CompileOutput = {
  readonly status: CompilationStatus;
  readonly diagnostics: readonly Diagnostic[];
  readonly diagnosticsTotal: number;
  readonly semanticBoundaryNotice: typeof SEMANTIC_BOUNDARY_NOTICE;
  readonly hashes: {
    readonly sourceHash: Sha256 | null;
    readonly semanticHash: string | null;
    readonly lockfileHash: string | null;
    readonly irHash: string | null;
    readonly artifactHash: Sha256 | null;
  };
  /** The canonical IR (IF-21); null when any ERROR remains. */
  readonly ir: ProcedureIR | null;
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

const resolveStage: Stage = (state, env, options) => {
  if (state.model === undefined) return { state, diagnostics: [] };
  const references = collectReferences(state.model.document);
  const resolution = resolveReferences(state.model.document, references, env, state.sourceMap);
  let model = state.model;
  const view = contractView(model, resolution);
  if (model.requiredFacts === null && view !== null) {
    // A referenced contract lists its required facts in the resolved content.
    const requiredFacts = qualifyFacts(model.document, model.factRoots, view.requiredFacts);
    model = { ...model, requiredFacts };
  }
  const provenance = analyzeProvenance(model, env, options.purpose, state.sourceMap);
  return {
    state: { ...state, model, references, resolution, provenance: provenance.entries },
    diagnostics: [...resolution.diagnostics, ...provenance.diagnostics],
  };
};

const typecheckStage: Stage = (state) => {
  const { model, resolution, sourceMap } = state;
  if (model === undefined || resolution === undefined) return { state, diagnostics: [] };
  const scope = buildTypeScope(model.document, resolution.lookups);
  const { expressions, diagnostics } = compileExpressions(model, scope, sourceMap);
  return { state: { ...state, scope, expressions }, diagnostics };
};

const cfgStage: Stage = (state) => {
  if (state.model === undefined) return { state, diagnostics: [] };
  const { cfg, diagnostics } = buildCfg(state.model, state.sourceMap);
  return { state: { ...state, cfg }, diagnostics };
};

const structureStage: Stage = (state) => {
  const { model, cfg } = state;
  if (model === undefined || cfg === undefined) return { state, diagnostics: [] };
  return { state, diagnostics: analyzeStructure(model, cfg, state.sourceMap) };
};

const dataflowStage: Stage = (state) => {
  const { model, cfg, resolution, sourceMap } = state;
  if (model === undefined || cfg === undefined || resolution === undefined) {
    return { state, diagnostics: [] };
  }
  const input = { model, cfg, expressions: state.expressions, resolution };
  return {
    state,
    diagnostics: analyzeDataflow(sourceMap === undefined ? input : { ...input, sourceMap }),
  };
};

const policyStage: Stage = (state) => {
  const { model, resolution, cfg, sourceMap } = state;
  if (model === undefined || resolution === undefined) return { state, diagnostics: [] };
  const diagnostics = analyzeEvidence(model, resolution, sourceMap);
  if (cfg !== undefined) {
    const input = { model, cfg, expressions: state.expressions };
    diagnostics.push(
      ...analyzeObligations(sourceMap === undefined ? input : { ...input, sourceMap }),
    );
  }
  return { state, diagnostics };
};

const contextStage: Stage = (state) => {
  const { model, resolution } = state;
  if (model === undefined || resolution === undefined) return { state, diagnostics: [] };
  return {
    state,
    diagnostics: analyzeContext(model, resolution, state.expressions, state.sourceMap),
  };
};

const decisionsStage: Stage = (state) => {
  const { model, cfg, scope, resolution } = state;
  if (model === undefined || cfg === undefined || scope === undefined || resolution === undefined) {
    return { state, diagnostics: [] };
  }
  const context = {
    cfg,
    guards: state.expressions.edgeGuards,
    scope,
    seed: state.sourceHash ?? sha256Canonical(state.text),
    ...(state.sourceMap === undefined ? {} : { sourceMap: state.sourceMap }),
  };
  const decisions = analyzeDecisions(context);
  const schemaClasses = model.decisionRules
    ? resolution.routeClasses(model.decisionRules.outputType)
    : {};
  const rules = analyzeRuleSet(model, state.expressions.ruleGuards, schemaClasses, context);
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
  ['structure', structureStage],
  ['dataflow', dataflowStage],
  ['decisions', decisionsStage],
  ['policy', policyStage],
  ['context', contextStage],
];

/**
 * Hash of the semantic options (S06-DR-057): features and strictness. Purpose and message locale
 * change diagnostics only, never the IR.
 */
export function optionsHash(options: CompilerOptions): Sha256 {
  return sha256Canonical({
    features: [...new Set(options.features)].sort(),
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
    expressions: NO_EXPRESSIONS,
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
  const failed = hasErrors(sorted);
  const { model, cfg, resolution, scope, sourceHash } = state;
  let sealed: ReturnType<typeof emitIR> | null = null;
  if (!failed && model && cfg && resolution && scope && sourceHash) {
    hooks.onStage?.('ir', 'start');
    sealed = emitIR({
      model,
      cfg,
      resolution,
      scope,
      expressions: state.expressions,
      sourceHash,
      optionsHash: optionsHash(options),
      features: options.features,
      provenance: state.provenance ?? [],
    });
    hooks.onStage?.('ir', 'end');
  }
  return {
    status: failed ? 'FAILED' : 'SUCCEEDED',
    diagnostics: sorted.slice(0, MAX_DIAGNOSTICS),
    diagnosticsTotal: sorted.length,
    semanticBoundaryNotice: SEMANTIC_BOUNDARY_NOTICE,
    hashes: {
      sourceHash: state.sourceHash ?? null,
      semanticHash: sealed?.hashes.semanticHash ?? null,
      lockfileHash: sealed?.hashes.lockfileHash ?? null,
      irHash: sealed?.hashes.irHash ?? null,
      artifactHash: sealed?.hashes.artifactHash ?? null,
    },
    ir: sealed?.ir ?? null,
    optionsHash: optionsHash(options),
    analysisSummary: { decisions: state.decisions, skipped: state.skipped },
    state,
  };
}
