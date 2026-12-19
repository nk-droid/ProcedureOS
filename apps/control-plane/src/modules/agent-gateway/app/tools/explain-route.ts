import {
  CompilationResultView,
  ExecutionView,
  ListProcedureVersionsResult,
  PermissionFilteredExplanation,
} from '@procedureos/contracts';
import type { AgentBusPort, ExplainRouteInput, ExplanationChain } from '@procedureos/contracts';
import { citationsOf } from '../../domain/citations.js';
import { untrusted } from '../../domain/text.js';
import { ask, link, okAnswer, tryAsk } from '../answer.js';
import type { ToolAnswer } from '../answer.js';
import { resolveRun } from '../resolve.js';

const MAX_RULES = 10;
const MAX_FACTS = 8;
const MAX_RECORDS = 5;

/** A fact value an agent may read: scalars as they are, anything else as short untrusted text. */
function factValue(value: unknown): unknown {
  if (value === null || typeof value === 'boolean' || typeof value === 'number') return value;
  return untrusted(typeof value === 'string' ? value : JSON.stringify(value));
}

/** The Jira or Confluence records behind a fact; a title is there only if this user may read it. */
const recordsOf = (fact: ExplanationChain['facts'][number]) =>
  fact.sources.slice(0, MAX_RECORDS).map((source) => ({
    record: source.displayKey ?? null,
    ...(source.title === undefined ? {} : { title: untrusted(source.title) }),
    ...(source.url === undefined ? {} : { url: source.url }),
  }));

/** The SOP clauses each rule of this exact procedure version cites (`SQ-4.3`), by rule. */
async function clausesByRule(
  bus: AgentBusPort,
  procedure: ExecutionView['procedure'],
): Promise<ReadonlyMap<string, readonly string[]> | null> {
  const versions = await tryAsk(
    bus,
    'listProcedureVersions',
    { procedureId: procedure.id },
    ListProcedureVersionsResult,
  );
  const compilationId = versions.ok
    ? versions.value.items.find((item) => item.versionId === procedure.versionId)?.compilationId
    : undefined;
  if (compilationId === undefined) return null;
  const compiled = await tryAsk(
    bus,
    'getCompilationResult',
    { compilationId, include: ['ir'] },
    CompilationResultView,
  );
  if (!compiled.ok || compiled.value.ir === undefined) return null;
  const byRule = new Map<string, string[]>();
  for (const { kind, element, anchor } of citationsOf(compiled.value.ir)) {
    if (kind !== 'rule') continue;
    const clause = anchor.replace(/^id:/, '');
    const known = byRule.get(element) ?? [];
    if (!known.includes(clause)) byRule.set(element, [...known, clause]);
  }
  return byRule;
}

/**
 * `explain-route`: why the run took its route. One block per rule that fired: the facts it read
 * and the records behind them (`getDecisionExplanation`, filtered to what this user may see), the
 * SOP clauses the rule comes from, and the obligations it added.
 */
export async function explainRoute(
  bus: AgentBusPort,
  input: ExplainRouteInput,
): Promise<ToolAnswer> {
  const { runId, limits: runLimits } = await resolveRun(bus, input);
  const run = await ask(bus, 'getExecution', { runId }, ExecutionView);
  const links = [link('Open the run', 'execution', { runId }, { tab: 'context' })];
  const decision = run.currentDecision;
  const base = {
    runId,
    state: run.state,
    procedure: { key: run.procedure.key, version: run.procedure.versionLabel },
  };
  if (decision === undefined) {
    return okAnswer({
      tool: 'explain-route',
      summary: `Run ${runId} is ${run.state} and has no recorded routing decision yet.`,
      data: { ...base, route: null, rules: [] },
      links,
      limits: runLimits,
    });
  }

  const limits: string[] = [...runLimits];
  const explained = await tryAsk(
    bus,
    'getDecisionExplanation',
    { decisionId: decision.decisionId },
    PermissionFilteredExplanation,
  );
  const chains = explained.ok ? explained.value.chains : [];
  const clauses = await clausesByRule(bus, run.procedure);
  const fired = decision.matchedRuleIds.slice(0, MAX_RULES);
  const rules = fired.map((rule) => {
    const own = chains.filter((chain) => chain.rule.ruleId === rule);
    // Every chain of a rule repeats the facts the rule read; one copy says it.
    const facts = new Map(own.flatMap((chain) => chain.facts).map((fact) => [fact.path, fact]));
    if (facts.size > MAX_FACTS) {
      limits.push(`Only ${String(MAX_FACTS)} of ${String(facts.size)} facts of ${rule} are shown.`);
    }
    return {
      rule,
      sopClauses: clauses?.get(rule) ?? [],
      facts: [...facts.values()].slice(0, MAX_FACTS).map((fact) => ({
        fact: fact.path,
        value: factValue(fact.value),
        state: fact.state,
        records: recordsOf(fact),
      })),
      obligationsAdded: [...new Set(own.map((chain) => chain.obligation.requiredActionKey))],
    };
  });

  if (!explained.ok || chains.some((chain) => chain.disclosureLevel === 'ACTION_ONLY')) {
    limits.push('Some facts behind the rules are not available to you.');
  }
  if (explained.ok && explained.value.notices.includes('SAMPLE_CONTEXT')) {
    limits.push('The facts come from sample data, not from Jira.');
  }
  if (clauses === null) limits.push('The SOP clauses behind the rules could not be read.');
  if (decision.matchedRuleIds.length > MAX_RULES) {
    limits.push(
      `Only ${String(MAX_RULES)} of ${String(decision.matchedRuleIds.length)} rules are shown.`,
    );
  }

  const said = rules.map(({ rule, sopClauses, facts }) => {
    const read = facts
      .filter(({ value }) => typeof value === 'boolean' || typeof value === 'number')
      .map(({ fact, value, records }) => {
        const keys = records.flatMap(({ record }) => (record === null ? [] : [record]));
        return `${fact} = ${String(value)}${keys.length === 0 ? '' : ` (from ${keys.join(', ')})`}`;
      });
    return (
      `rule ${rule} fired` +
      (read.length === 0 ? '' : ` on ${read.join(' and ')}`) +
      (sopClauses.length === 0 ? '' : `, as SOP clauses ${sopClauses.join(', ')} require`)
    );
  });
  return okAnswer({
    tool: 'explain-route',
    summary:
      `Run ${runId} took the ${decision.route} route` +
      (said.length === 0 ? ': no rule fired.' : ` because ${said.join('; ')}.`),
    data: { ...base, route: decision.route, evaluatedAt: decision.evaluatedAt, rules },
    links,
    limits,
  });
}
