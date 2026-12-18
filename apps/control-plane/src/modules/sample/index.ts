/**
 * Module `sample` public service interface (S00 §6): the sample workspace of the judge path
 * (plans/specs/00-program/judge-path-and-ai-drafter.md §3, A1–A3). Owner: S03.
 * Other modules may import ONLY this file (R-DEP-01).
 */
export {
  loadSampleWorkspaceCommand,
  publishSampleSopRevisionCommand,
  resetSampleWorkspaceCommand,
  SAMPLE_LOAD_STALE_MS,
} from './app/commands/sample-workspace-commands.js';
export type { SampleWorkspaceCommandDeps } from './app/commands/sample-workspace-commands.js';
export {
  aiDraftedProcedureNotWired,
  getSampleTourProgressQuery,
  getSampleWorkspaceQuery,
} from './app/queries/sample-workspace-queries.js';
export type { AiDraftedProcedureHook } from './app/queries/sample-workspace-queries.js';
export {
  PROCEDURE_KEY as SAMPLE_PROCEDURE_KEY,
  SAMPLE_CAPA_LINK_ID,
  SampleLoadError,
  SampleLoader,
  sampleContextFor,
} from './app/loader.js';
export type { SampleLoaderDeps } from './app/loader.js';
export { sampleAwareConfluence, sampleAwareJiraClients } from './adapters/sample-aware.js';
export {
  SAMPLE_ACCOUNT_PREFIX,
  SAMPLE_ADMIN_ACCOUNT,
  SAMPLE_PERSONAS,
  personaPrincipal,
  personaViews,
  samplePersona,
} from './domain/personas.js';
export type { SamplePersona } from './domain/personas.js';
export { SAMPLE_SOP_PAGE_ID, sampleConfluenceSource } from './fixtures/confluence.js';
export {
  SAMPLE_PROJECT,
  SAMPLE_REQUESTS,
  SAMPLE_SITES,
  findingIdOf,
  sampleFieldIds,
  sampleFindings,
  sampleJiraClients,
} from './fixtures/jira.js';
export type { SampleJiraOptions, SampleRegisterIssue } from './fixtures/jira.js';
export { SAMPLE_CONTENT } from './fixtures/sample-content.generated.js';
export type { SampleContent, SampleSeedStep } from './fixtures/sample-content.js';
export { readPointer, readState } from './infra/sample-repository.js';
export type { SampleState, SampleWorkspacePointer } from './infra/sample-repository.js';
