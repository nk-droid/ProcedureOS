import {
  EXECUTION_TERMINAL_STATES,
  ExecutionView,
  GetExecutionObligationsResult,
  GetRequiredEvidenceResult,
} from '@procedureos/contracts';
import type {
  AgentBusPort,
  ObligationView,
  OpenObligationsInput,
  RequiredEvidenceItem,
} from '@procedureos/contracts';
import { untrusted } from '../../domain/text.js';
import { ask, link, okAnswer, tryAsk } from '../answer.js';
import type { ToolAnswer } from '../answer.js';
import { resolveRun } from '../resolve.js';

const MAX_OPEN = 15;
const MAX_DONE = 10;
const OPEN_STATUSES = new Set(['ACTIVE', 'REQUIRES_REVIEW']);

/**
 * `open-obligations`: what still stands between the run and its decision. Only an
 * `EXECUTION_GATE` does; a `QUALIFICATION_CONDITION` is a follow-up that stays open after the
 * decision (the same split as the run's checklist in the web app), and a finished run is blocked
 * by nothing. What each obligation needs comes from its evidence contract, and the role that must
 * act from the obligation or the contract's reviewer. People record the decision.
 */
export async function openObligations(
  bus: AgentBusPort,
  input: OpenObligationsInput,
): Promise<ToolAnswer> {
  const { runId, limits: runLimits } = await resolveRun(bus, input);
  const run = await ask(bus, 'getExecution', { runId }, ExecutionView);
  const obligations = await ask(
    bus,
    'getExecutionObligations',
    { runId },
    GetExecutionObligationsResult,
  );
  const limits: string[] = [...runLimits];
  const evidence = await tryAsk(bus, 'getRequiredEvidence', { runId }, GetRequiredEvidenceResult);
  const byObligation = new Map<string, RequiredEvidenceItem>(
    evidence.ok ? evidence.value.required.map((item) => [item.obligationId, item]) : [],
  );
  if (!evidence.ok) limits.push('The evidence each obligation needs is not available to you.');

  const view = (o: ObligationView) => {
    const item = byObligation.get(o.obligationId);
    const role =
      o.approvalRoleKey ?? item?.nextAction.roleKey ?? item?.contract.reviewerRole?.roleKey;
    return {
      key: o.key,
      status: o.status,
      activatedByRule: o.activatingRuleId ?? null,
      needs: [
        ...(item === undefined ? [] : ['evidence']),
        ...(o.approvalRoleKey === undefined ? [] : ['approval']),
      ],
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
  };
  const open = obligations.items.filter((o) => OPEN_STATUSES.has(o.status));
  const closed = obligations.items.filter((o) => !OPEN_STATUSES.has(o.status));
  const finished = (EXECUTION_TERMINAL_STATES as readonly string[]).includes(run.state);
  const gates = open.filter((o) => o.lifecycle === 'EXECUTION_GATE');
  const followUps = open.filter((o) => o.lifecycle === 'QUALIFICATION_CONDITION');
  const blocking = finished ? [] : gates;
  if (blocking.length > MAX_OPEN) {
    limits.push(`Only ${String(MAX_OPEN)} of ${String(blocking.length)} are listed.`);
  }
  if (closed.length > MAX_DONE) {
    limits.push(
      `Only ${String(MAX_DONE)} of ${String(closed.length)} resolved obligations are listed.`,
    );
  }

  const shown = blocking.slice(0, MAX_OPEN).map(view);
  const follow =
    followUps.length === 0
      ? ''
      : ` ${String(followUps.length)} follow-up(s) stay open after the decision and do not block it: ` +
        `${followUps.map((o) => o.key).join(', ')}.`;
  const recorded = run.finalDecisionAck;
  const status = finished
    ? recorded === undefined
      ? `is ${run.state} and no longer waits for a decision.`
      : `is ${run.state}: a person recorded the decision on ${recorded.at}. Nothing blocks it.`
    : blocking.length === 0
      ? `is ${run.state}: no obligation blocks the decision. A person records it in ProcedureOS.`
      : `is ${run.state}: ${String(blocking.length)} obligation(s) must close before the decision: ` +
        `${shown.map((o) => (o.mustAct === null ? o.key : `${o.key} (${o.mustAct.role})`)).join(', ')}.`;
  return okAnswer({
    tool: 'open-obligations',
    summary: `Run ${runId} ${status}${follow}`,
    data: {
      runId,
      state: run.state,
      ...(recorded === undefined ? {} : { decisionRecordedAt: recorded.at }),
      blockingTheDecision: shown,
      followUpsAfterTheDecision: followUps.slice(0, MAX_OPEN).map(view),
      resolved: closed.slice(0, MAX_DONE).map((o) => ({ key: o.key, status: o.status })),
      runBlockedBy: run.blockReasons.map((reason) => ({
        code: reason.code,
        mustAct:
          reason.responsibleRoleKey === undefined ? null : { role: reason.responsibleRoleKey },
        nextAction: reason.nextAction,
      })),
      decisionCanBeRecorded: !finished && gates.length === 0,
    },
    links: [link('Open the run', 'execution', { runId }, { tab: 'evidence' })],
    limits,
  });
}
