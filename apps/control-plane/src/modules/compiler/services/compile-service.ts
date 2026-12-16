import {
  COMPILER_VERSION,
  IR_VERSION,
  compile,
  irHash,
  optionsHash as hashOptions,
  type CompileOutput,
  type CompilerOptions,
  type SemanticDiff,
  type StageName,
} from '@procedureos/compiler';
import { sha256Canonical } from '@procedureos/contracts';
import type {
  Clock,
  CompilePurpose,
  CompilerDiagnosticView,
  IdGenerator,
  Instant,
  Principal,
  TenantId,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import { parsePdl, type Diagnostic } from '@procedureos/pdl';
import type { Database } from '@procedureos/kernel';
import type {
  CompilationView,
  CompileResult,
  CompilerPort,
  SemanticDiffPort,
  StoredIr,
} from '../../procedure/index.js';
import {
  insertCompilation,
  readCompilation,
  type StoredCompilation,
  type StoredDependency,
} from '../infra/compilation-results.js';
import type { CompileCatalog, FactSchemaSource } from '../ports.js';
import { diffStoredIRs } from './diff-service.js';
import { buildEnvironment } from './environment-builder.js';

/**
 * `CompilerService` (S06 design §5.4; T06-036, R1 cut): compiles inline (no worker pool, T06-035
 * is cut), stores every compilation once per dedupe key and implements S09's `CompilerPort`
 * (IF-21) over the stored row.
 */

export type CompileTelemetry = {
  readonly purpose: CompilePurpose;
  readonly status: StoredCompilation['status'];
  readonly errorCount: number;
  readonly durationMs: number;
  readonly deduplicated: boolean;
};

export type CompilerServiceDeps = {
  readonly db: Pick<Database, 'withTenantTx'>;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  /** IF-14 (S05). Without it every `schema:` ref stays unresolved. */
  readonly factSchemas?: FactSchemaSource;
  /** Installed packages and action descriptors; without it imports stay unresolved. */
  readonly catalog?: CompileCatalog;
  /** Metrics and logs; never document content (design §8). */
  readonly onCompiled?: (event: CompileTelemetry) => void;
  /** Milliseconds for stage timings; `performance.now` by default. */
  readonly timer?: () => number;
};

export type CompileRequest = {
  /** A PDL document as JSON value, or PDL text (YAML or JSON). */
  readonly document: unknown;
  readonly purpose: CompilePurpose;
  readonly draft?: {
    readonly draftId: string;
    readonly procedureId: string;
    readonly revision: number;
  };
  readonly features?: readonly string[];
};

export type CompileOutcome = {
  readonly compilation: StoredCompilation;
  readonly deduplicated: boolean;
};

/** Diagnostics stored per row (design §3.1: ≤ 2,000). */
const STORED_DIAGNOSTICS = 2_000;

const OPTIONS_BY_PURPOSE: Readonly<
  Record<CompilePurpose, Pick<CompilerOptions, 'purpose' | 'strictness'>>
> = {
  DRAFT: { purpose: 'DRAFT', strictness: 'STANDARD' },
  EXTRACTION_CANDIDATE: { purpose: 'DRAFT', strictness: 'STANDARD' },
  TEST: { purpose: 'DRAFT', strictness: 'STANDARD' },
  PUBLICATION: { purpose: 'PUBLICATION', strictness: 'PUBLICATION' },
};

export function diagnosticView(d: Diagnostic): CompilerDiagnosticView {
  return {
    code: d.code,
    severity: d.severity,
    stage: d.stage,
    message: d.message,
    pointer: d.location.pointer,
    fixHint: d.suggestedFix?.description ?? null,
    docsAnchor: d.docsAnchor,
  };
}

/** `<kind>:<key>@<version>` → the fields S09's dependency gate reads. */
export function dependencyOf(dep: {
  readonly ref: string;
  readonly kind: string;
  readonly contentHash: string;
}): StoredDependency {
  const rest = dep.ref.startsWith(`${dep.kind}:`) ? dep.ref.slice(dep.kind.length + 1) : dep.ref;
  const at = rest.lastIndexOf('@');
  return at <= 0
    ? { kind: dep.kind, key: rest, hash: dep.contentHash }
    : {
        kind: dep.kind,
        key: rest.slice(0, at),
        version: rest.slice(at + 1),
        hash: dep.contentHash,
      };
}

export function createdByOf(principal: Principal): string {
  if (principal.type === 'USER') return `user:${principal.accountId}`;
  if (principal.type === 'AGENT_ON_BEHALF_OF_USER') return `agent:${principal.accountId}`;
  if (principal.type === 'APP') return `app:${principal.reason}`;
  return `job:${principal.jobKey}`;
}

function countsOf(diagnostics: readonly Diagnostic[]): StoredCompilation['counts'] {
  const count = (severity: Diagnostic['severity']) =>
    diagnostics.filter((d) => d.severity === severity).length;
  return {
    error: count('ERROR'),
    warning: count('WARNING'),
    info: count('INFO'),
    hint: count('HINT'),
  };
}

function textOf(document: unknown): { readonly text: string; readonly value: unknown } {
  if (typeof document !== 'string') return { text: JSON.stringify(document), value: document };
  const parsed = parsePdl(document);
  return { text: document, value: parsed.ok ? parsed.value : undefined };
}

export class CompilerService implements CompilerPort, SemanticDiffPort {
  readonly #deps: CompilerServiceDeps;

  constructor(deps: CompilerServiceDeps) {
    this.#deps = deps;
  }

  /** Compiles and stores in the caller's transaction; an identical compile returns its row. */
  async compileInTx(
    tx: Tx,
    ctx: TrustedContext,
    request: CompileRequest,
    now: Instant,
  ): Promise<CompileOutcome> {
    const timer = this.#deps.timer ?? (() => performance.now());
    const started = timer();
    const { text, value } = textOf(request.document);
    const built = await buildEnvironment(
      tx,
      ctx.tenantId,
      value,
      this.#deps.factSchemas,
      this.#deps.catalog,
    );
    const options: CompilerOptions = {
      ...OPTIONS_BY_PURPOSE[request.purpose],
      features: [...new Set(request.features ?? [])].sort(),
    };
    const stageMs: Partial<Record<StageName, number>> = {};
    const opened = new Map<StageName, number>();
    const output: CompileOutput = compile({ text }, built.environment, options, {
      onStage: (stage, phase) => {
        if (phase === 'start') opened.set(stage, timer());
        else stageMs[stage] = Math.round(timer() - (opened.get(stage) ?? timer()));
      },
    });
    const durationMs = Math.max(0, Math.round(timer() - started));
    const optionsHash = hashOptions(options);
    const sourceHash = output.hashes.sourceHash;
    const dedupeKey = sha256Canonical({
      v: 1,
      purpose: request.purpose,
      draft: request.draft ?? null,
      source: sourceHash ?? sha256Canonical({ text }),
      compilerVersion: COMPILER_VERSION,
      optionsHash,
      environment: built.digest,
    });
    const succeeded = output.status === 'SUCCEEDED' && output.ir !== null;
    const stored = output.diagnostics.slice(0, STORED_DIAGNOSTICS).map(diagnosticView);
    const outcome = await insertCompilation(tx, ctx.tenantId, {
      id: this.#deps.ids.next('cmp'),
      procedureId: request.draft?.procedureId ?? null,
      draftId: request.draft?.draftId ?? null,
      draftRevision: request.draft?.revision ?? null,
      purpose: request.purpose,
      status: succeeded ? 'SUCCEEDED' : 'FAILED',
      compilerVersion: COMPILER_VERSION,
      irVersion: succeeded ? IR_VERSION : null,
      options: { ...options },
      optionsHash,
      sourceHash,
      semanticHash: succeeded ? output.hashes.semanticHash : null,
      irHash: succeeded ? output.hashes.irHash : null,
      artifactHash: succeeded ? output.hashes.artifactHash : null,
      counts: countsOf(output.diagnostics),
      diagnostics: stored,
      diagnosticsTotal: output.diagnosticsTotal,
      diagnosticsTruncated: output.diagnosticsTotal > stored.length,
      ir: succeeded ? output.ir : null,
      resolvedDependencies: (output.state.resolution?.dependencies ?? []).map(dependencyOf),
      analysisSummary: {
        semanticBoundaryNotice: output.semanticBoundaryNotice.messageKey,
        decisions: output.analysisSummary.decisions,
        skipped: output.analysisSummary.skipped,
      },
      metrics: { durationMs, stageMs },
      durationMs,
      dedupeKey,
      createdBy: createdByOf(ctx.principal),
      createdAt: now,
    });
    this.#deps.onCompiled?.({
      purpose: request.purpose,
      status: outcome.compilation.status,
      errorCount: outcome.compilation.counts.error,
      durationMs,
      deduplicated: outcome.deduplicated,
    });
    return outcome;
  }

  /** IF-21 for S09: a candidate compiles with publication strictness in its own transaction. */
  async compile(
    ctx: TrustedContext,
    req: { readonly document: unknown; readonly target: 'DRAFT' | 'CANDIDATE' },
  ): Promise<CompileResult> {
    const purpose: CompilePurpose = req.target === 'CANDIDATE' ? 'PUBLICATION' : 'DRAFT';
    const { compilation } = await this.#deps.db.withTenantTx(ctx, {}, (tx) =>
      this.compileInTx(tx, ctx, { document: req.document, purpose }, this.#deps.clock.now()),
    );
    return compileResultOf(compilation);
  }

  async getCompilation(
    tx: Tx,
    ctx: TrustedContext,
    compilationId: string,
  ): Promise<CompilationView | null> {
    const found = await readCompilation(tx, ctx.tenantId, compilationId);
    return found === null
      ? null
      : {
          compilationId: found.id,
          documentHash: found.sourceHash ?? '',
          irHash: found.irHash,
          errorCount: found.counts.error,
        };
  }

  /**
   * IF-25 for S09: a succeeded compilation's IR with its `irHash` recomputed over the stored value
   * (everything but `hashes`, JCS), so a row changed after compilation shows as a hash mismatch.
   */
  async getCompiledIr(tx: Tx, tenantId: TenantId, compilationId: string): Promise<StoredIr | null> {
    const found = await readCompilation(tx, tenantId, compilationId);
    if (found?.status !== 'SUCCEEDED' || found.ir === null) return null;
    const unhashed: Record<string, unknown> = { ...found.ir };
    Reflect.deleteProperty(unhashed, 'hashes');
    return {
      compilationId: found.id,
      ir: found.ir,
      computedIrHash: irHash(unhashed as Parameters<typeof irHash>[0]),
    };
  }

  supportedIrSchemaVersions(): readonly string[] {
    return [IR_VERSION];
  }

  /** IF-22 for S09 and S14: the semantic diff of two stored IRs of one procedure. */
  diff(
    _ctx: TrustedContext,
    left: { readonly irHash: string; readonly ir: unknown },
    right: { readonly irHash: string; readonly ir: unknown },
  ): Promise<SemanticDiff> {
    return Promise.resolve(diffStoredIRs(left, right));
  }
}

/** A stored compilation as S09's port result; the IR is present only when it succeeded. */
export function compileResultOf(c: StoredCompilation): CompileResult {
  return {
    compilationId: c.id,
    irHash: c.irHash ?? '',
    irSchemaVersion: c.irVersion ?? IR_VERSION,
    compilerVersion: c.compilerVersion,
    optionsHash: c.optionsHash,
    ir: c.ir,
    diagnostics: c.diagnostics.map((d) => ({
      code: d.code,
      severity: d.severity === 'HINT' ? 'INFO' : d.severity,
      path: d.pointer,
    })),
    errorCount: c.counts.error,
    resolvedDependencies: c.resolvedDependencies.map((d) => ({ ...d })),
  };
}
