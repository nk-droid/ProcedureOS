import { AiProviderError } from '@procedureos/contracts';
import type {
  AiProvider,
  DraftingDiagnosticView,
  DraftingFallbackReason,
  DraftingKind,
  DraftingMode,
  DraftingPassKey,
  DraftingPassView,
  DraftingReviewItem,
  DraftingStage,
  SourceDiffEntry,
  StructuredGenerationRequest,
} from '@procedureos/contracts';
import type { Assembled, AssemblyContext, DraftItems } from '../domain/assemble.js';
import { EMPTY_ITEMS, assembleFull, assemblePatch } from '../domain/assemble.js';
import type { DraftingClause, RefClause } from '../domain/clauses.js';
import { renderSourceBlock, withLocalRefs } from '../domain/clauses.js';
import { clauseCoverage } from '../domain/coverage.js';
import {
  detectEmbeddedInstructions,
  embeddedInstructionReviewItems,
} from '../domain/embedded-instructions.js';
import type { GroundingIndex } from '../domain/grounding.js';
import { groundItems, groundingIndex } from '../domain/grounding.js';
import { baseClauseReviews, patchScope } from '../domain/patch-scope.js';
import type { PatchScope } from '../domain/patch-scope.js';
import { applyRepairPatches, evidenceKeys } from '../domain/repair.js';
import type { RawItems } from '../domain/repair.js';
import type { ReviewItemInput } from '../domain/review-items.js';
import { numberReviewItems } from '../domain/review-items.js';
import { skeletonItems } from '../domain/skeleton.js';
import type { DraftingVocabulary } from '../domain/vocabulary.js';
import { PROMPTS, promptHashes, promptSetHash } from '../prompts/registry.js';
import type { BaseOutline } from '../prompts/render.js';
import {
  baseOutlineOf,
  outlineInstruction,
  repairInstruction,
  rulesInstruction,
  systemText,
} from '../prompts/render.js';
import type { ZodType } from 'zod';
import type { Issue, OutlineOutput, RepairOutput, RulesOutput } from '../schemas/passes.js';
import { PASS_SCHEMAS, jsonSchemaOf } from '../schemas/passes.js';

/*
 * The drafting pipeline (S07 design §5, trimmed to OUTLINE, RULES and compile-repair): source
 * clauses in, a PDL document and its review items out. It holds no transaction: model calls run
 * between the job's short transactions, and the one write each call needs (reserving the daily
 * allowance) goes through `reserveCall`. Any AI failure falls back to the skeleton draft with the
 * reason recorded; the skeleton never fails.
 */

export const MAX_REPAIR_ROUNDS = 3;
const CALL_TIMEOUT_MS = 240_000;
/** A call is not started with less time than this left before the run's deadline. */
const MIN_CALL_WINDOW_MS = 10_000;
/** Reasoning models spend this budget on thinking too, so it is far above the size of a reply. */
const MAX_OUTPUT_TOKENS = { OUTLINE: 24_000, RULES: 24_000, COMPILE_REPAIR: 16_000 } as const;
const MAX_REMAINING_DIAGNOSTICS = 200;

export type DraftCompileResult = {
  readonly errors: number;
  readonly warnings: number;
  readonly diagnostics: readonly DraftingDiagnosticView[];
};

/** Compiles a document at DRAFT purpose, pure (composition binds the package catalog). */
export type DraftCompiler = { compile(document: Record<string, unknown>): DraftCompileResult };

export type DraftingCallEvent = {
  readonly pass: DraftingPassKey;
  readonly round: number;
  readonly outcome: 'OK' | 'INVALID_OUTPUT' | 'TRUNCATED' | 'REFUSAL' | 'ERROR' | 'CAP_REACHED';
  readonly code: string | null;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly durationMs: number;
};

export type PipelineInput = {
  readonly runId: string;
  readonly kind: DraftingKind;
  readonly requestedMode: DraftingMode;
  readonly source: {
    readonly sourceId: string;
    readonly snapshotId: string;
    readonly version: string;
  };
  readonly procedure: {
    readonly key: string;
    readonly name: string;
    readonly releaseVersion: string;
  };
  /** Every clause of the snapshot, in order. */
  readonly clauses: readonly DraftingClause[];
  /** Patch runs: the base version's document and the clause diff from its snapshot. */
  readonly patch: {
    readonly base: Record<string, unknown>;
    readonly diff: readonly SourceDiffEntry[];
  } | null;
  readonly vocabulary: DraftingVocabulary;
  /** `null` when no model is configured (AI_NOT_CONFIGURED). */
  readonly provider: AiProvider | null;
  readonly compiler: DraftCompiler;
  /** Reserves one call of the daily allowance; `false` once it is used up. */
  readonly reserveCall: () => Promise<boolean>;
  /** The data block's boundary token, random per run. */
  readonly boundary: string;
  readonly tenantIdHash: string;
  readonly correlationId: string;
  readonly monotonicMs: () => number;
  /** Monotonic time after which no model call starts. */
  readonly deadlineAt: number;
  readonly signal: { readonly aborted: boolean };
  readonly onStage?: (stage: DraftingStage) => Promise<void>;
  readonly onCall?: (event: DraftingCallEvent) => void;
};

export type PipelineResult = {
  readonly mode: DraftingMode;
  readonly fallbackReason: DraftingFallbackReason | null;
  readonly document: Record<string, unknown>;
  readonly reviewItems: DraftingReviewItem[];
  readonly coverage: { total: number; covered: string[]; uncovered: string[] };
  readonly diagnostics: {
    errors: number;
    warnings: number;
    remaining: DraftingDiagnosticView[];
  };
  readonly passes: DraftingPassView[];
  readonly counts: {
    items: number;
    groundingFailures: number;
    repairRounds: number;
    providerCalls: number;
  };
  readonly tokens: { input: number; output: number };
  readonly provider: { key: string; model: string } | null;
  readonly promptHashes: Record<string, string>;
};

/** Why the AI path stopped; the pipeline then drafts the skeleton. */
class Fallback extends Error {
  constructor(
    readonly reason: DraftingFallbackReason,
    readonly code: string,
  ) {
    super(`drafting fell back: ${reason}`);
    this.name = 'Fallback';
  }
}

type Ledger = {
  passes: DraftingPassView[];
  calls: number;
  input: number;
  output: number;
};

const ISSUE_REVIEW: Readonly<
  Record<Issue['kind'], { kind: ReviewItemInput['kind']; detail: string }>
> = {
  AMBIGUITY: {
    kind: 'AMBIGUITY',
    detail: 'The model found this clause ambiguous; decide how it applies before publication.',
  },
  CONFLICTING_INSTRUCTION: {
    kind: 'AMBIGUITY',
    detail: 'The model found clauses that contradict each other; decide which one applies.',
  },
  MISSING_ROLE: {
    kind: 'MISSING_ROLE',
    detail: 'The model found a step without a named role; choose who performs it.',
  },
  UNDEFINED_TERM: {
    kind: 'AMBIGUITY',
    detail: 'The model found a term the source does not define; check how the draft reads it.',
  },
  EMBEDDED_INSTRUCTION: {
    kind: 'EMBEDDED_INSTRUCTION',
    detail: 'The model reported text addressed to it in this clause; it was treated as data only.',
  },
};

function issueReviews(issues: readonly Issue[], index: GroundingIndex): ReviewItemInput[] {
  return issues.map((issue) => {
    const mapped = ISSUE_REVIEW[issue.kind];
    return {
      kind: mapped.kind,
      severity: issue.kind === 'EMBEDDED_INSTRUCTION' ? 'BLOCKING' : 'ADVISORY',
      code: `MODEL_${issue.kind}`,
      clauseIds: issue.refs.flatMap((ref) => {
        const clause = index.byRef.get(ref);
        return clause === undefined ? [] : [clause.clauseId];
      }),
      detail: mapped.detail,
    };
  });
}

type GroundedSet = {
  readonly items: DraftItems;
  readonly reviews: ReviewItemInput[];
  readonly dropped: number;
  readonly kept: number;
};

function groundAll(index: GroundingIndex, raw: RawItems): GroundedSet {
  const evidenceNames = evidenceKeys(raw.rules.evidence);
  const roles = groundItems(index, raw.outline.roles, (r) => `role:${r.key}`);
  const steps = groundItems(index, raw.outline.steps, (s) => `step:${s.key}`);
  const ends = groundItems(index, raw.outline.ends, (e) => `end:${e.key}`);
  const obligations = groundItems(index, raw.rules.obligations, (o) => `obligation:${o.key}`);
  const evidence = groundItems(
    index,
    raw.rules.evidence,
    (_, n) => `evidence:${evidenceNames[n] ?? ''}`,
  );
  const policies = groundItems(index, raw.rules.policies, (p) => `policy:${p.policy}`);
  const separations = groundItems(index, raw.rules.separations, (s) => `separation:${s.key}`);
  const all = [roles, steps, ends, obligations, evidence, policies, separations];
  const flagged = all.flatMap((r) =>
    r.kept
      .filter((item) => item.flagged)
      .map((item): ReviewItemInput => ({
        kind: 'EMBEDDED_INSTRUCTION',
        severity: 'BLOCKING',
        code: 'ITEM_CITES_FLAGGED_CLAUSE',
        clauseIds: item.refs.map((r) => r.clauseId),
        item: item.itemId,
        detail:
          'This item cites a clause flagged as containing instructions; confirm it is policy.',
      })),
  );
  return {
    items: {
      roles: roles.kept,
      steps: steps.kept,
      ends: ends.kept,
      obligations: obligations.kept,
      evidence: evidence.kept,
      policies: policies.kept,
      separations: separations.kept,
    },
    reviews: [...all.flatMap((r) => r.reviews), ...flagged],
    dropped: all.reduce((n, r) => n + r.dropped, 0),
    kept: all.reduce((n, r) => n + r.kept.length, 0),
  };
}

function remainingReviews(result: DraftCompileResult): ReviewItemInput[] {
  return result.diagnostics
    .filter((d) => d.severity === 'ERROR')
    .map((d) => ({
      kind: 'REMAINING_DIAGNOSTIC',
      severity: 'BLOCKING',
      code: d.code,
      pointer: d.pointer,
      detail: `The draft does not compile here yet (${d.code}); fix it in the editor.`,
    }));
}

export async function runDraftingPipeline(input: PipelineInput): Promise<PipelineResult> {
  const ledger: Ledger = { passes: [], calls: 0, input: 0, output: 0 };
  const all = [...input.clauses].sort((a, b) => a.seq - b.seq);
  const scope: PatchScope | null = input.patch === null ? null : patchScope(input.patch.diff, all);
  const inScope = scope === null ? all : scope.changed;
  const refs = withLocalRefs(inScope);
  const hits = detectEmbeddedInstructions(inScope);
  const index = groundingIndex(
    refs,
    hits.map((h) => h.clauseId),
  );
  const reviews: ReviewItemInput[] = [...embeddedInstructionReviewItems(hits)];
  const promptSet = promptSetHash();
  const context = (mode: DraftingMode): AssemblyContext => ({
    runId: input.runId,
    source: input.source,
    procedure: input.procedure,
    vocabulary: input.vocabulary,
    provenanceClass: mode === 'AI' ? 'AI_SUGGESTION' : 'DERIVED',
    mode,
    model: mode === 'AI' ? (input.provider?.model ?? null) : null,
    promptHash: mode === 'AI' ? promptSet : null,
  });
  const assemble = (mode: DraftingMode, items: DraftItems): Assembled =>
    input.patch === null
      ? assembleFull(context(mode), items)
      : assemblePatch(context(mode), input.patch.base, items);

  let mode: DraftingMode = 'SKELETON';
  let fallbackReason: DraftingFallbackReason | null = null;
  let assembled: Assembled | null = null;
  let compiled: DraftCompileResult | null = null;
  let counts = { items: 0, groundingFailures: 0, repairRounds: 0 };

  if (input.requestedMode === 'SKELETON') {
    fallbackReason = null;
  } else if (input.provider === null) {
    fallbackReason = 'AI_NOT_CONFIGURED';
  } else if (refs.length === 0) {
    // Nothing changed that the model could read: the patch is the base with a new version.
    mode = 'AI';
  } else {
    try {
      const ai = await runAiPasses(input, input.provider, refs, index, ledger, assemble);
      mode = 'AI';
      assembled = ai.assembled;
      compiled = ai.compiled;
      counts = ai.counts;
      reviews.push(...ai.reviews);
    } catch (error) {
      if (!(error instanceof Fallback)) throw error;
      fallbackReason = error.reason;
    }
  }

  if (assembled === null) {
    await input.onStage?.('ASSEMBLING');
    if (mode === 'AI') {
      assembled = assemble('AI', EMPTY_ITEMS);
    } else if (input.patch === null) {
      const skeleton = skeletonItems(refs);
      reviews.push(...skeleton.reviews);
      assembled = assemble('SKELETON', skeleton.items);
      counts = { ...counts, items: skeleton.items.steps.length + skeleton.items.roles.length };
    } else {
      assembled = assemble('SKELETON', EMPTY_ITEMS);
      reviews.push(
        ...refs.map((c): ReviewItemInput => ({
          kind: 'SKELETON_PLACEHOLDER',
          severity: 'BLOCKING',
          code: 'CHANGED_CLAUSE_NOT_DRAFTED',
          clauseIds: [c.clauseId],
          detail:
            'This clause is new or reworded and was not drafted; add what it requires by hand.',
        })),
      );
    }
    await input.onStage?.('COMPILING');
    compiled = input.compiler.compile(assembled.document);
  }
  const final = compiled ?? input.compiler.compile(assembled.document);
  reviews.push(...assembled.reviews);
  if (scope !== null && input.patch !== null)
    reviews.push(...baseClauseReviews(input.patch.base, scope));
  const coverage = clauseCoverage(inScope, assembled.document);
  reviews.push(...coverage.reviews, ...remainingReviews(final));

  return {
    mode,
    fallbackReason:
      mode === 'SKELETON' && input.requestedMode === 'SKELETON' ? 'REQUESTED' : fallbackReason,
    document: assembled.document,
    reviewItems: numberReviewItems(reviews).slice(0, 500),
    coverage: { total: coverage.total, covered: coverage.covered, uncovered: coverage.uncovered },
    diagnostics: {
      errors: final.errors,
      warnings: final.warnings,
      remaining: final.diagnostics
        .filter((d) => d.severity === 'ERROR' || d.severity === 'WARNING')
        .slice(0, MAX_REMAINING_DIAGNOSTICS),
    },
    passes: ledger.passes,
    counts: { ...counts, providerCalls: ledger.calls },
    tokens: { input: ledger.input, output: ledger.output },
    provider:
      input.provider === null || ledger.calls === 0
        ? null
        : { key: input.provider.key, model: input.provider.model },
    promptHashes: mode === 'AI' && ledger.calls > 0 ? promptHashes() : {},
  };
}

type AiOutcome = {
  readonly assembled: Assembled;
  readonly compiled: DraftCompileResult;
  readonly counts: { items: number; groundingFailures: number; repairRounds: number };
  readonly reviews: ReviewItemInput[];
};

async function runAiPasses(
  input: PipelineInput,
  provider: AiProvider,
  refs: readonly RefClause[],
  index: GroundingIndex,
  ledger: Ledger,
  assemble: (mode: DraftingMode, items: DraftItems) => Assembled,
): Promise<AiOutcome> {
  const stableContext = renderSourceBlock(refs, input.boundary);
  const base: BaseOutline | null = input.patch === null ? null : baseOutlineOf(input.patch.base);
  const call = <T>(pass: DraftingPassKey, round: number, instruction: string) =>
    structuredCall<T>(input, provider, ledger, pass, round, stableContext, instruction);

  await input.onStage?.('PASS_OUTLINE');
  const outline = await call<OutlineOutput>(
    'OUTLINE',
    1,
    outlineInstruction(input.vocabulary, base),
  );
  await input.onStage?.('PASS_RULES');
  const rules = await call<RulesOutput>(
    'RULES',
    1,
    rulesInstruction(input.vocabulary, outline, base),
  );
  let raw: RawItems = { outline, rules };
  const issueItems = issueReviews([...outline.issues, ...rules.issues], index);

  await input.onStage?.('GROUNDING');
  let grounded = groundAll(index, raw);
  await input.onStage?.('ASSEMBLING');
  let assembled = assemble('AI', grounded.items);
  await input.onStage?.('COMPILING');
  let compiled = input.compiler.compile(assembled.document);
  let rounds = 0;
  while (compiled.errors > 0 && rounds < MAX_REPAIR_ROUNDS) {
    rounds += 1;
    await input.onStage?.('REPAIRING');
    let patches;
    try {
      ({ patches } = await call<RepairOutput>(
        'COMPILE_REPAIR',
        rounds,
        repairInstruction(
          raw,
          compiled.diagnostics.filter((d) => d.severity === 'ERROR'),
        ),
      ));
    } catch (error) {
      // A failed repair keeps the draft as it is; what still fails becomes review items.
      if (error instanceof Fallback) break;
      throw error;
    }
    raw = applyRepairPatches(raw, patches).items;
    grounded = groundAll(index, raw);
    assembled = assemble('AI', grounded.items);
    compiled = input.compiler.compile(assembled.document);
  }
  return {
    assembled,
    compiled,
    counts: { items: grounded.kept, groundingFailures: grounded.dropped, repairRounds: rounds },
    reviews: [...issueItems, ...grounded.reviews],
  };
}

/** One pass call with its single repair turn; every failure becomes a {@link Fallback}. */
async function structuredCall<T>(
  input: PipelineInput,
  provider: AiProvider,
  ledger: Ledger,
  pass: DraftingPassKey,
  round: number,
  stableContext: string,
  instruction: string,
): Promise<T> {
  const schema = PASS_SCHEMAS[pass];
  const template =
    pass === 'OUTLINE' ? PROMPTS.outline : pass === 'RULES' ? PROMPTS.rules : PROMPTS.repair;
  const view: DraftingPassView = {
    key: pass,
    round,
    status: 'FAILED',
    calls: 0,
    inputTokens: 0,
    outputTokens: 0,
    durationMs: 0,
    itemCount: 0,
    failure: null,
  };
  const record = (patch: Partial<DraftingPassView>) => {
    Object.assign(view, patch);
  };
  ledger.passes.push(view);
  let repair: StructuredGenerationRequest<T>['repair'];
  for (let turn = 0; turn < 2; turn += 1) {
    const remaining = input.deadlineAt - input.monotonicMs();
    if (input.signal.aborted || remaining < MIN_CALL_WINDOW_MS) {
      record({ failure: 'DEADLINE_EXCEEDED' });
      throw new Fallback('DEADLINE_EXCEEDED', 'DEADLINE_EXCEEDED');
    }
    if (!(await input.reserveCall())) {
      input.onCall?.({
        pass,
        round,
        outcome: 'CAP_REACHED',
        code: 'DAILY_CAP_REACHED',
        inputTokens: 0,
        outputTokens: 0,
        durationMs: 0,
      });
      record({ failure: 'DAILY_CAP_REACHED' });
      throw new Fallback('DAILY_CAP_REACHED', 'DAILY_CAP_REACHED');
    }
    ledger.calls += 1;
    view.calls += 1;
    const request: StructuredGenerationRequest<T> = {
      purpose: 'DRAFTING',
      system: {
        id: PROMPTS.system.id,
        version: PROMPTS.system.version,
        text: systemText(input.boundary),
      },
      stableContext,
      instruction,
      schema: {
        id: schema.id,
        version: schema.version,
        zod: schema.zod as unknown as ZodType<T>,
        jsonSchema: jsonSchemaOf(schema.zod),
      },
      effort: 'medium',
      maxOutputTokens: MAX_OUTPUT_TOKENS[pass],
      timeoutMs: Math.min(CALL_TIMEOUT_MS, remaining - 1_000),
      ...(repair === undefined ? {} : { repair }),
      trace: {
        tenantIdHash: input.tenantIdHash,
        runId: input.runId,
        pass: `${pass}:${template.id}@${template.version}`,
        chunk: 0,
        correlationId: input.correlationId,
      },
    };
    let result;
    try {
      result = await provider.generateStructured(request, input.signal);
    } catch (error) {
      const code = error instanceof AiProviderError ? error.code : 'UNAVAILABLE';
      input.onCall?.({
        pass,
        round,
        outcome: 'ERROR',
        code,
        inputTokens: 0,
        outputTokens: 0,
        durationMs: 0,
      });
      record({ failure: `AI_${code}` });
      throw new Fallback(
        code === 'TIMEOUT' ? 'DEADLINE_EXCEEDED' : 'PROVIDER_FAILED',
        `AI_${code}`,
      );
    }
    const { usage, durationMs } = result.meta;
    ledger.input += usage.inputTokens;
    ledger.output += usage.outputTokens;
    record({
      inputTokens: view.inputTokens + usage.inputTokens,
      outputTokens: view.outputTokens + usage.outputTokens,
      durationMs: view.durationMs + durationMs,
    });
    input.onCall?.({
      pass,
      round,
      outcome: result.kind,
      code: null,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      durationMs,
    });
    switch (result.kind) {
      case 'OK': {
        record({ status: 'SUCCEEDED', failure: null, itemCount: itemCount(result.value) });
        return result.value;
      }
      case 'INVALID_OUTPUT':
        repair = { issues: result.issues };
        record({ failure: 'AI_OUTPUT_REJECTED' });
        continue;
      case 'TRUNCATED':
        record({ failure: 'AI_OUTPUT_TRUNCATED' });
        throw new Fallback('OUTPUT_REJECTED', 'AI_OUTPUT_TRUNCATED');
      case 'REFUSAL':
        record({ failure: 'AI_REFUSAL' });
        throw new Fallback('PROVIDER_FAILED', 'AI_REFUSAL');
    }
  }
  throw new Fallback('OUTPUT_REJECTED', 'AI_OUTPUT_REJECTED');
}

function itemCount(value: unknown): number {
  if (typeof value !== 'object' || value === null) return 0;
  return Object.values(value).reduce<number>(
    (n, entry) => n + (Array.isArray(entry) ? entry.length : 0),
    0,
  );
}
