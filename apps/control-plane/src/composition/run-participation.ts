import type { Clock, Environment, IdGenerator, TenantId, Tx } from '@procedureos/contracts';
import { EvidenceRepository } from '../modules/evidence/index.js';
import type { RunParticipation } from '../modules/runtime/index.js';
import {
  createWorkRepos,
  resolverRoleMappingLookup,
  workSystemContexts,
} from '../modules/work/index.js';
import type {
  RoleMappingLookup,
  RoleMappingResolverPort,
  WorkRepos,
} from '../modules/work/index.js';

export type RunParticipationDeps = {
  readonly assignments: Pick<
    WorkRepos['assignments'],
    'participationOfRun' | 'openPoolKeys' | 'runIdsOfParticipant'
  >;
  readonly evidence: Pick<
    EvidenceRepository,
    | 'reviewerBindings'
    | 'contractsAwaitingReview'
    | 'runIdsAwaitingReview'
    | 'assessorsOfRun'
    | 'runIdsAssessedBy'
  >;
  /** S03's role mappings at the trusted clock, without group expansion (no gateway call). */
  readonly roles: RoleMappingLookup;
  readonly clock: Pick<Clock, 'now'>;
};

/**
 * Who takes part in a run besides its initiator and requester: the accounts a `PARTICIPATING`
 * `execution.read` grant (PARTICIPANT, APPROVER; S03 design §4.4) lets read it (S03-AC-028).
 * - The holder of each held or completed assignment of its steps (S11 design §3.2, §5.1): a
 *   performer or an approver keeps the run after acting. A `REASSIGNED` or `CANCELLED` row counts
 *   for nobody: its holder was moved off the step or never acted.
 * - The active members of each pool with an open pooled assignment, who may claim it (S11 design
 *   §4.2, `getTaskDetail`: "participant or eligible").
 * - The active members of the reviewer role mapping (S12-DR-007/-032) of the run's evidence that
 *   awaits review (S12 UC-12-01), and whoever recorded a reviewer assessment on its evidence.
 *
 * Group members are not expanded, so a read makes no gateway call; they become eligible at
 * decision time (S11-DR-024).
 */
export function runParticipation(deps: RunParticipationDeps): RunParticipation {
  /** Active members by mapping key, each key resolved once. */
  const membersOf = async (tx: Tx, tenantId: TenantId, keys: readonly string[]) => {
    const at = deps.clock.now();
    const members = new Map<string, readonly string[]>();
    for (const key of new Set(keys)) {
      const resolved = await deps.roles.resolve(tx, tenantId, key, at);
      members.set(
        key,
        resolved.status === 'UNMAPPED'
          ? []
          : resolved.users.filter((u) => u.active).map((u) => u.accountId),
      );
    }
    return members;
  };
  return {
    async participantsOf(tx, tenantId, runId) {
      const assigned = await deps.assignments.participationOfRun(tx, tenantId, runId);
      const awaiting = new Set(await deps.evidence.contractsAwaitingReview(tx, tenantId, runId));
      const reviewers =
        awaiting.size === 0
          ? []
          : (await deps.evidence.reviewerBindings(tx, tenantId)).filter((c) => awaiting.has(c.id));
      const assessors = await deps.evidence.assessorsOfRun(tx, tenantId, runId);
      const members = await membersOf(tx, tenantId, [
        ...assigned.openPoolKeys,
        ...reviewers.map((r) => r.roleBinding),
      ]);
      return [
        ...new Set([...assigned.holders, ...assessors, ...[...members.values()].flat()]),
      ].sort();
    },
    async runIdsOf(tx, tenantId, accountId) {
      const poolKeys = await deps.assignments.openPoolKeys(tx, tenantId);
      const contracts = await deps.evidence.reviewerBindings(tx, tenantId);
      const members = await membersOf(tx, tenantId, [
        ...poolKeys,
        ...contracts.map((c) => c.roleBinding),
      ]);
      const mine = (key: string) => members.get(key)?.includes(accountId) === true;
      const assigned = await deps.assignments.runIdsOfParticipant(
        tx,
        tenantId,
        accountId,
        poolKeys.filter(mine),
      );
      const reviewable = await deps.evidence.runIdsAwaitingReview(
        tx,
        tenantId,
        contracts.filter((c) => mine(c.roleBinding)).map((c) => c.id),
      );
      const assessed = await deps.evidence.runIdsAssessedBy(tx, tenantId, accountId);
      return [...new Set([...assigned, ...reviewable, ...assessed])].sort();
    },
  };
}

/**
 * {@link runParticipation} over S11's assignments, S12's contracts and assessments and S03's role
 * mapping resolver, as the processes compose it.
 */
export function composeRunParticipation(deps: {
  readonly environment: Environment;
  readonly clock: Clock;
  readonly ids: Pick<IdGenerator, 'next'>;
  readonly roleMappings: RoleMappingResolverPort;
}): RunParticipation {
  return runParticipation({
    assignments: createWorkRepos(deps.clock).assignments,
    evidence: new EvidenceRepository(),
    roles: resolverRoleMappingLookup({
      resolver: deps.roleMappings,
      contexts: workSystemContexts(deps),
    }),
    clock: deps.clock,
  });
}
