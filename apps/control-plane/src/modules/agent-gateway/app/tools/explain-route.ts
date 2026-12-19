import { ExecutionView, PermissionFilteredExplanation } from '@procedureos/contracts';
import type { AgentAnswer, AgentBusPort, ExplainRouteInput } from '@procedureos/contracts';
import { untrusted } from '../../domain/text.js';
import { link, okAnswer, tryAsk, ask } from '../answer.js';
import { resolveRun } from '../resolve.js';

const MAX_CHAINS = 10;
const MAX_FACTS = 6;

/** A fact value an agent may read: scalars as they are, anything else as short untrusted text. */
function factValue(value: unknown): unknown {
  if (value === null || typeof value === 'boolean' || typeof value === 'number') return value;
  return untrusted(typeof value === 'string' ? value : JSON.stringify(value));
}

/**
 * `explain-route`: why the run took its route. The route and the rules that fired come from the
 * run's current decision; the facts behind them from `getDecisionExplanation`, which filters them
 * to what this user may see.
 */
export async function explainRoute(
  bus: AgentBusPort,
  input: ExplainRouteInput,
): Promise<AgentAnswer> {
  const runId = await resolveRun(bus, input);
  const run = await ask(bus, 'getExecution', { runId }, ExecutionView);
  const links = [link('Open the run', 'execution', { runId }, { tab: 'context' })];
  const decision = run.currentDecision;
  const base = {
    runId,
    state: run.state,
    procedure: { key: run.procedure.key, version: run.procedure.versionLabel },
    outcome: run.terminal?.outcome ?? null,
  };
  if (decision === undefined) {
    return okAnswer({
      tool: 'explain-route',
      summary: `Run ${runId} is ${run.state} and has no recorded routing decision yet.`,
      data: { ...base, route: null, rulesFired: [], chains: [] },
      links,
    });
  }

  const limits: string[] = [];
  const explained = await tryAsk(
    bus,
    'getDecisionExplanation',
    { decisionId: decision.decisionId },
    PermissionFilteredExplanation,
  );
  let chains: unknown[] = [];
  if (explained.ok) {
    const all = explained.value.chains;
    chains = all.slice(0, MAX_CHAINS).map((chain) => ({
      rule: chain.rule.ruleId,
      ruleVersion: chain.rule.ruleVersion,
      ...(chain.rule.clauseRef === undefined
        ? {}
        : {
            clause: {
              sourceId: chain.rule.clauseRef.sourceId,
              anchor: chain.rule.clauseRef.anchor,
              sourceVersion: chain.rule.clauseRef.sourceVersion,
            },
          }),
      obligation: chain.obligation.requiredActionKey,
      responsibleRole: chain.obligation.responsibleRole,
      obligationStatus: chain.obligation.status,
      disclosure: chain.disclosureLevel,
      facts: chain.facts.slice(0, MAX_FACTS).map((fact) => ({
        path: fact.path,
        state: fact.state,
        provenance: fact.provenanceClass,
        value: factValue(fact.value),
      })),
    }));
    if (all.length > MAX_CHAINS)
      limits.push(
        `Only the first ${String(MAX_CHAINS)} of ${String(all.length)} rule chains are shown.`,
      );
    if (all.some((chain) => chain.facts.length > MAX_FACTS)) {
      limits.push(`Only the first ${String(MAX_FACTS)} facts of each chain are shown.`);
    }
    if (explained.value.notices.length > 0) {
      limits.push(`Notices: ${explained.value.notices.join(', ')}.`);
    }
  } else {
    limits.push('The facts behind the rules are not available to you.');
  }

  const rules = decision.matchedRuleIds;
  return okAnswer({
    tool: 'explain-route',
    summary:
      `Run ${runId} took the ${decision.route} route` +
      (rules.length === 0
        ? ': no rule fired.'
        : `; ${String(rules.length)} rule(s) fired: ${rules.join(', ')}.`),
    data: {
      ...base,
      decisionId: decision.decisionId,
      route: decision.route,
      evaluatedAt: decision.evaluatedAt,
      rulesFired: rules,
      chains,
    },
    links,
    limits,
  });
}
