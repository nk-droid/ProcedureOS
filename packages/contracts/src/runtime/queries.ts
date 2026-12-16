import { z } from 'zod';
import { ExecutionState, ObligationStatus } from '../enums.js';
import { zId, zInstant } from '../validation/index.js';
import { RuntimeDataOrigin } from './enums.js';
import {
  ExecutionSummary,
  ExecutionView,
  ObligationView,
  StepView,
  zProcedureKey,
} from './views.js';

/*
 * Params and results of the runtime queries (S10 design §4.2). Params are the `params` of the S02
 * query envelope; `listExecutions` pages with the envelope's `page` (keyset `(updatedAt, runId)`).
 * Every query needs `execution.read`; a run the caller cannot see is `NOT_FOUND` (S10-DR-101).
 * Agents (Rovo, MCP) may call these and nothing else (D-13), so `runtimeQueryJsonSchemas()`
 * publishes their params as JSON Schema for agent tools (D-17).
 */

export const GetExecutionParams = z.strictObject({ runId: zId('run') });
export type GetExecutionParams = z.output<typeof GetExecutionParams>;

export const ListExecutionsParams = z.strictObject({
  state: z.array(ExecutionState).min(1).max(ExecutionState.options.length).optional(),
  procedureKey: zProcedureKey.optional(),
  scopeVersionId: zId('qsc').optional(),
  dataOrigin: RuntimeDataOrigin.optional(),
  namespace: z.string().min(1).max(64).optional(),
  updatedAfter: zInstant.optional(),
});
export type ListExecutionsParams = z.output<typeof ListExecutionsParams>;

export const GetExecutionObligationsParams = z.strictObject({
  runId: zId('run'),
  status: z.array(ObligationStatus).min(1).max(ObligationStatus.options.length).optional(),
});
export type GetExecutionObligationsParams = z.output<typeof GetExecutionObligationsParams>;

export const GetExecutionObligationsResult = z.strictObject({
  items: z.array(ObligationView).max(1000),
});
export type GetExecutionObligationsResult = z.output<typeof GetExecutionObligationsResult>;

export const GetStepDetailParams = z.strictObject({ runId: zId('run'), stepId: zId('stp') });
export type GetStepDetailParams = z.output<typeof GetStepDetailParams>;

/**
 * The runtime query catalog. `getExecutionTimeline` is not published yet (PRG-DEC-02); a list
 * result is the item schema, paged by the S02 `Page` envelope.
 */
export const RUNTIME_QUERIES = {
  getExecution: { permission: 'execution.read', params: GetExecutionParams, result: ExecutionView },
  listExecutions: {
    permission: 'execution.read',
    params: ListExecutionsParams,
    result: ExecutionSummary,
  },
  getExecutionObligations: {
    permission: 'execution.read',
    params: GetExecutionObligationsParams,
    result: GetExecutionObligationsResult,
  },
  getStepDetail: { permission: 'execution.read', params: GetStepDetailParams, result: StepView },
} as const;
export type RuntimeQueryName = keyof typeof RUNTIME_QUERIES;

/** JSON Schema (draft 2020-12) of each runtime query's params, for agent tool definitions (D-17). */
export function runtimeQueryJsonSchemas(): Record<RuntimeQueryName, Record<string, unknown>> {
  const out = {} as Record<RuntimeQueryName, Record<string, unknown>>;
  for (const [name, entry] of Object.entries(RUNTIME_QUERIES) as [
    RuntimeQueryName,
    (typeof RUNTIME_QUERIES)[RuntimeQueryName],
  ][]) {
    out[name] = z.toJSONSchema(entry.params, { io: 'input', unrepresentable: 'any' });
  }
  return out;
}
