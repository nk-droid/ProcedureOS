import type {
  AuthorizationService,
  AuthzDecision,
  HumanStepView,
  Instant,
  ResolvedPrincipals,
  TenantId,
  Tx,
} from '@procedureos/contracts';
import { buildEventRegistry } from '@procedureos/contracts';
import { WORK_EVENTS } from '@procedureos/contracts/work';
import { KernelOutboxWriter, SystemClock, UlidGenerator } from '@procedureos/kernel';
import type { HumanIrContext, IrHumanNode } from '../../src/modules/work/domain/ir-types.js';
import { createWorkRepos } from '../../src/modules/work/gateway/repos.js';
import type { IrContextSource, RoleMappingLookup } from '../../src/modules/work/ports/index.js';

/**
 * In-memory ports and a deps builder for the S11 gateway tests: the IR slice, role mappings and
 * IAM are fakes; repositories, outbox and the database are real.
 */

const HASH_1 = `sha256:${'1'.repeat(64)}`;

/** The IR slice per node; every node gets the roles below. */
export class FakeIrContext implements IrContextSource {
  readonly nodes = new Map<string, IrHumanNode>();
  readonly required = new Map<string, readonly string[]>();
  roles: HumanIrContext['roles'] = [
    { key: 'inspector', mappingKey: 'role-mapping:inspectors' },
    { key: 'financeApprover', mappingKey: 'role-mapping:finance-approvers' },
  ];
  policies: HumanIrContext['policies'] = {
    requesterSelfApproval: 'FORBIDDEN',
    evidencePerformerSoleApproval: 'FORBIDDEN',
  };
  obligations: HumanIrContext['obligations'] = [];
  /** Default-locale label texts by key. */
  labels: Record<string, string> = {};
  checkpoints: HumanIrContext['checkpoints'] = [];
  /** Failure to inject: the source throws it on `load`. */
  failure: Error | undefined;

  load(_tx: Tx, step: HumanStepView): Promise<HumanIrContext> {
    if (this.failure !== undefined) return Promise.reject(this.failure);
    const node = this.nodes.get(step.nodeId);
    const fields = (this.required.get(step.nodeId) ?? []).map((key) => ({
      key,
      type: 'string',
      required: true,
      label: key,
    }));
    const form = step.node.form;
    return Promise.resolve({
      roles: this.roles,
      policies: this.policies,
      obligations: this.obligations,
      ...(this.checkpoints === undefined ? {} : { checkpoints: this.checkpoints }),
      forms:
        form === undefined
          ? []
          : [
              {
                ref: form.formKey,
                contentHash: form.definitionHash,
                normalized: {
                  id: form.formKey,
                  fields: [...fields, { key: 'notes', type: 'string', label: 'Notes' }],
                },
              },
            ],
      ...(node === undefined ? {} : { node }),
      ...(Object.keys(this.labels).length === 0 ? {} : { labels: this.labels }),
    });
  }
}

/** Role mappings by key; an unknown key is `UNMAPPED`. */
export class FakeRoleMappings implements RoleMappingLookup {
  readonly members = new Map<string, readonly string[]>();
  /** Calls, to assert no lookup happened. */
  readonly lookups: string[] = [];

  resolve(
    _tx: Tx,
    _tenantId: TenantId,
    mappingKey: string,
    at: Instant,
  ): Promise<ResolvedPrincipals> {
    this.lookups.push(mappingKey);
    const accounts = this.members.get(mappingKey);
    return Promise.resolve({
      mappingKey,
      status: accounts === undefined ? 'UNMAPPED' : accounts.length === 0 ? 'EMPTY' : 'RESOLVED',
      policyVersionId: 'policy-v1',
      resolvedAt: at,
      requiredPermissions: [],
      users: (accounts ?? []).map((accountId) => ({
        accountId,
        via: 'DIRECT' as const,
        memberDecisionGrant: true,
        active: true,
      })),
      groups: [],
    });
  }
}

/** `authorize` that records its calls and answers a fixed decision. */
export class FakeIam implements Pick<AuthorizationService, 'authorize'> {
  readonly calls: { action: string; resource: unknown; facts: unknown }[] = [];
  decision: Partial<AuthzDecision> = {};

  authorize(
    _ctx: unknown,
    action: string,
    resource: unknown,
    facts?: unknown,
  ): Promise<AuthzDecision> {
    this.calls.push({ action, resource, facts });
    const allowed = this.decision.allowed ?? true;
    return Promise.resolve({
      allowed,
      ...(allowed ? {} : { code: 'FORBIDDEN' as const }),
      policyVersionId: 'policy-v1',
      evaluatedPrincipal: 'user:test',
      reasons: [],
      ...this.decision,
    });
  }
}

export function createGatewayParts() {
  const ids = new UlidGenerator();
  const clock = new SystemClock();
  const ir = new FakeIrContext();
  const roles = new FakeRoleMappings();
  const iam = new FakeIam();
  const outbox = new KernelOutboxWriter({ ids, events: buildEventRegistry(WORK_EVENTS) });
  const repos = createWorkRepos(clock);
  return {
    ids,
    clock,
    ir,
    roles,
    iam,
    outbox,
    repos,
    deps: { ids, clock, ir, roles, iam, outbox },
  };
}

export { HASH_1 };
