/**
 * Module `extraction` public service interface (S00 §6). Owner: S07.
 * Other modules may import ONLY this file (R-DEP-01). The AI drafter (judge-path plan §4 B):
 * `startProcedureDrafting`, its worker job, and the run reads.
 */
export { registerExtractionCommands, extractionQueries } from './app/register.js';
export type { ExtractionCommandDeps } from './app/register.js';
export { RUN_DRAFTING_TASK } from './app/commands/start-procedure-drafting.js';
export { runDraftingTask } from './jobs/run-drafting.js';
export { hasSucceededAiRun } from './infra/run-repository.js';
export type { DraftWriter, DraftingLog, DraftingTaskDeps } from './jobs/run-drafting.js';
export { runDraftingPipeline, MAX_REPAIR_ROUNDS } from './app/drafting-pipeline.js';
export type {
  DraftCompileResult,
  DraftCompiler,
  PipelineInput,
  PipelineResult,
} from './app/drafting-pipeline.js';
export type {
  DraftingVocabulary,
  VocabularyContract,
  VocabularyRoleMapping,
} from './domain/vocabulary.js';
export { OllamaProvider, isOllamaCloud } from './infra/ollama-provider.js';
export type { FetchLike, OllamaProviderOptions } from './infra/ollama-provider.js';
