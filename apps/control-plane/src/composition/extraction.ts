import { collectReferences, compile, createResolutionEnvironment } from '@procedureos/compiler';
import type { Resolved, SchemaContent } from '@procedureos/compiler';
import { BUILTIN_FACT_SCHEMAS, sha256Canonical } from '@procedureos/contracts';
import type {
  AiProvider,
  DraftingDiagnosticView,
  FactSchemaV1,
  IdGenerator,
  TrustedContext,
} from '@procedureos/contracts';
import { KernelInvariantError } from '@procedureos/kernel';
import type { CommandBus, Secret, TenantJobContext } from '@procedureos/kernel';
import { printPdl } from '@procedureos/pdl';
import type { CompileCatalog } from '../modules/compiler/index.js';
import { OllamaProvider, runDraftingTask } from '../modules/extraction/index.js';
import type {
  DraftCompiler,
  DraftWriter,
  DraftingLog,
  DraftingVocabulary,
  ExtractionCommandDeps,
  FetchLike,
} from '../modules/extraction/index.js';

/*
 * The AI drafter (judge-path plan §4 B) as the process wires it: the Ollama provider from the
 * worker's configuration (none without a model and a key: drafts are then skeletons), the pure
 * DRAFT compile over the installed package, the industry vocabulary, and the draft writer, which
 * dispatches the procedure module's draft commands on the process's command bus as the user who
 * asked for the run (so authorization and separation of duties are the user's own).
 */

export type DrafterConfig = {
  readonly OLLAMA_HOST: string;
  readonly OLLAMA_API_KEY?: Secret | undefined;
  readonly OLLAMA_MODEL?: string | undefined;
  readonly POS_AI_DAILY_CALL_CAP: number;
};

/** The model the drafter calls, or `null` (AI_NOT_CONFIGURED) without a model name or key. */
export function drafterProvider(
  config: DrafterConfig | null,
  options: { readonly fetch?: FetchLike } = {},
): AiProvider | null {
  if (config?.OLLAMA_MODEL === undefined || config.OLLAMA_API_KEY === undefined) return null;
  return new OllamaProvider({
    host: config.OLLAMA_HOST,
    apiKey: config.OLLAMA_API_KEY,
    model: config.OLLAMA_MODEL,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
}

function schemaContent(schema: FactSchemaV1): SchemaContent {
  const fields: Record<string, SchemaContent['fields'][string]> = {};
  for (const [name, field] of Object.entries(schema.fields)) {
    fields[name] = {
      type: field.type,
      nullable: field.nullable,
      ...(field.values === undefined ? {} : { values: [...field.values] }),
    };
  }
  return { fields };
}

const BUILTIN_SCHEMAS: ReadonlyMap<string, Resolved<SchemaContent>> = new Map(
  BUILTIN_FACT_SCHEMAS.map((schema) => [
    schema.ref,
    { hash: sha256Canonical(schema), content: schemaContent(schema) },
  ]),
);

const MAX_MESSAGE = 1_000;

/**
 * Compiles a drafted document at DRAFT purpose, purely: the package from the catalog and the
 * built-in fact schemas (S05). A tenant's own fact schemas are not read here; a document naming
 * one shows it unresolved, as a remaining diagnostic for the author.
 */
export function draftCompiler(catalog: CompileCatalog): DraftCompiler {
  return {
    compile(document) {
      const environment = createResolutionEnvironment(collectReferences(document), {
        factSchema: (ref) => BUILTIN_SCHEMAS.get(ref) ?? null,
        package: (name, version) => catalog.package(name, version),
        action: (ref) => catalog.action(ref),
      });
      const out = compile({ text: JSON.stringify(document) }, environment, {
        purpose: 'DRAFT',
        strictness: 'STANDARD',
        features: [],
      });
      const diagnostics: DraftingDiagnosticView[] = out.diagnostics.map((d) => ({
        code: d.code.slice(0, 64),
        severity: d.severity,
        pointer: d.location.pointer.slice(0, 512),
        message: d.message.slice(0, MAX_MESSAGE),
        fixHint: d.suggestedFix?.description.slice(0, MAX_MESSAGE) ?? null,
      }));
      return {
        errors: diagnostics.filter((d) => d.severity === 'ERROR').length,
        warnings: diagnostics.filter((d) => d.severity === 'WARNING').length,
        diagnostics,
      };
    },
  };
}

/** The bus the writer dispatches on; bound once the process has composed it. */
export type DrafterBus = { bus: Pick<CommandBus, 'dispatch'> | null };

/** The requester's context in the worker: a user, no tokens, the run as the cause. */
function requesterContext(job: TenantJobContext, accountId: string, runId: string): TrustedContext {
  const trusted: TrustedContext = { ...job.trusted };
  delete (trusted as { continuationOf?: unknown }).continuationOf;
  return {
    ...trusted,
    principal: { type: 'USER', accountId },
    surface: 'WORKER',
    tokens: { user: false, app: false },
    causationId: runId,
    receivedAt: job.now,
  };
}

/**
 * Saves a drafted document as `createProcedureDraft` (origin EXTRACTION, the run as origin ref)
 * then `saveProcedureDraft` (SYSTEM save with the source snapshot), joined to the job's
 * transaction; keys derive from the run, so a retried job replays instead of drafting twice.
 */
export function busDraftWriter(holder: DrafterBus, ids: IdGenerator): DraftWriter {
  return {
    async write(job, tx, input) {
      const bus = holder.bus;
      if (bus === null) {
        throw new KernelInvariantError(
          'extraction.writer_unbound',
          'the drafter has no command bus',
        );
      }
      const ctx = requesterContext(job, input.requestedBy, input.runId);
      const commandId = () => ids.next('cor').slice(4);
      const created = await bus.dispatch(
        ctx,
        {
          command: 'createProcedureDraft',
          schemaVersion: '1',
          commandId: commandId(),
          idempotencyKey: `drafting:${input.runId}:create`,
          payload: {
            procedureId: input.procedureId,
            origin: 'EXTRACTION',
            originRef: input.runId,
            ...(input.baseVersionId === null ? {} : { baseVersionId: input.baseVersionId }),
            document: input.document,
          },
        },
        { tx },
      );
      if (!created.ok) {
        return { ok: false, code: created.rejection.code, reason: created.rejection.reason ?? '' };
      }
      const draftId = (created.body as { result?: { draftId?: unknown } }).result?.draftId;
      if (typeof draftId !== 'string') {
        throw new KernelInvariantError(
          'extraction.writer_result',
          'createProcedureDraft gave no draft',
        );
      }
      const saved = await bus.dispatch(
        ctx,
        {
          command: 'saveProcedureDraft',
          schemaVersion: '1',
          commandId: commandId(),
          idempotencyKey: `drafting:${input.runId}:save`,
          expected: [{ aggregate: 'procedure_draft', id: draftId as `drf_${string}`, revision: 1 }],
          payload: {
            draftId,
            document: input.document,
            yamlText: printPdl(input.document),
            saveKind: 'SYSTEM',
            sourceSnapshotIds: [input.snapshotId],
          },
        },
        { tx },
      );
      if (!saved.ok) {
        return { ok: false, code: saved.rejection.code, reason: saved.rejection.reason ?? '' };
      }
      return { ok: true, draftId };
    },
  };
}

export type ComposedExtraction = {
  readonly commands: ExtractionCommandDeps;
  readonly task: ReturnType<typeof runDraftingTask>;
  /** Binds the bus the writer dispatches on (late: the bus needs the task registry first). */
  bind(bus: Pick<CommandBus, 'dispatch'>): void;
};

export function composeExtraction(deps: {
  readonly catalog: CompileCatalog;
  readonly vocabulary: () => DraftingVocabulary;
  readonly ids: IdGenerator;
  /** The worker's configuration; `null` in `api`, which queues runs and never runs them. */
  readonly config: DrafterConfig | null;
  readonly viewer: ExtractionCommandDeps['viewer'];
  readonly log?: DraftingLog;
  readonly fetch?: FetchLike;
  readonly boundary?: () => string;
  /** Tests: the model each run uses, read when the run starts (default: from `config`). */
  readonly provider?: () => AiProvider | null;
}): ComposedExtraction {
  const holder: DrafterBus = { bus: null };
  const provider = drafterProvider(
    deps.config,
    deps.fetch === undefined ? {} : { fetch: deps.fetch },
  );
  const task = runDraftingTask({
    vocabulary: deps.vocabulary,
    compiler: draftCompiler(deps.catalog),
    provider: deps.provider ?? (() => provider),
    dailyCap: deps.config?.POS_AI_DAILY_CALL_CAP ?? 0,
    writer: busDraftWriter(holder, deps.ids),
    ...(deps.boundary === undefined ? {} : { boundary: deps.boundary }),
    ...(deps.log === undefined ? {} : { log: deps.log }),
  });
  return {
    commands: { viewer: deps.viewer },
    task,
    bind(bus) {
      holder.bus = bus;
    },
  };
}
