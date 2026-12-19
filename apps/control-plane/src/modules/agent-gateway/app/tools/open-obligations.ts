import {
  EXECUTION_TERMINAL_STATES,
  ExecutionView,
  GetExecutionObligationsResult,
  GetRequiredEvidenceResult,
} from '@procedureos/contracts';
import type {
  AgentAnswer,
  AgentBusPort,
  OpenObligationsInput,
  RequiredEvidenceItem,
} from '@procedureos/contracts';
import { untrusted } from '../../domain/text.js';
import { ask, link, okAnswer, tryAsk } from '../answer.js';
import { resolveRun } from '../resolve.js';

const MAX_OPEN = 15;
const MAX_DONE = 10;
const OPEN_STATUSES = new Set(['ACTIVE', 'REQUIRES_REVIEW']);

/**
 * `open-obligations`: what still stands between the run and its decision. Open and satisfied
 * obligations come from the run, what each needs from the evidence contracts, and the role that
 * must act from the obligation or the contract's reviewer. Whether the decision can be recorded
 * is only told, never done: people record it.
 */
export async function openObligations(
  bus: AgentBusPort,
  input: OpenObligationsInput,
): Promise<AgentAnswer> {
  const runId = await resolveRun(bus, input);
  const run = await ask(bus, 'getExecution', { runId }, ExecutionView);
  const obligations = await ask(
    bus,
    'getExecutionObligations',
    { runId },
    GetExecutionObligationsResult,
  );
  const limits: string[] = [];
  const evidence = await tryAsk(bus, 'getRequiredEvidence', { runId }, GetRequiredEvidenceResult);
  const byObligation = new Map<string, RequiredEvidenceItem>(
    evidence.ok ? evidence.value.required.map((item) => [item.obligationId, item]) : [],
  );
  if (!evidence.ok) limits.push('The evidence each obligation needs is not available to you.');

  const open = obligations.items.filter((o) => OPEN_STATUSES.has(o.status));
  const closed = obligations.items.filter((o) => !OPEN_STATUSES.has(o.status));
  const openShown = open.slice(0, MAX_OPEN).map((o) => {
    const item = byObligation.get(o.obligationId);
    const needs: string[] = [];
    if (item !== undefined) needs.push('evidence');
    if (o.approvalRoleKey !== undefined) needs.push('approval');
    const role =
      o.approvalRoleKey ?? item?.nextAction.roleKey ?? item?.contract.reviewerRole?.roleKey;
    return {
      key: o.key,
      status: o.status,
      activatedByRule: o.activatingRuleId ?? null,
      needs,
      mustAct: role === undefined ? null : { role },
      ...(item === undefined
        ? {}
        : {
            evidence: {
              contract: item.contract.ref,
              title: untrusted(item.contract.title),
              gateSatisfied: item.gate.satisfied,
              ...(item.gate.blockReason === undefined
                ? {}
                : { blockedBecause: item.gate.blockReason }),
              next: item.nextAction.kind,
              submitted: item.current.length,
            },
          }),
    };
  });
  if (open.length > MAX_OPEN) {
    limits.push(`Only ${String(MAX_OPEN)} of ${String(open.length)} open obligations are listed.`);
  }
  if (closed.length > MAX_DONE) {
    limits.push(
      `Only ${String(MAX_DONE)} of ${String(closed.length)} resolved obligations are listed.`,
    );
  }

  const decisionReady =
    open.length === 0 && !(EXECUTION_TERMINAL_STATES as readonly string[]).includes(run.state);
  const blockedBy = run.blockReasons.map((reason) => ({
    code: reason.code,
    mustAct: reason.responsibleRoleKey === undefined ? null : { role: reason.responsibleRoleKey },
    nextAction: reason.nextAction,
  }));
  return okAnswer({
    tool: 'open-obligations',
    summary:
      `Run ${runId} is ${run.state}: ${String(open.length)} obligation(s) open, ` +
      `${String(closed.length)} resolved. ` +
      (open.length === 0
        ? 'Nothing blocks the decision on obligations; a person records it in ProcedureOS.'
        : 'The decision cannot be recorded until they are resolved.'),
    data: {
      runId,
      state: run.state,
      counts: run.obligations,
      open: openShown,
      resolved: closed.slice(0, MAX_DONE).map((o) => ({ key: o.key, status: o.status })),
      blockedBy,
      decisionCanBeRecorded: decisionReady,
    },
    links: [link('Open the run', 'execution', { runId }, { tab: 'evidence' })],
    limits,
  });
}
