import { sha256Canonical } from '@procedureos/contracts';
import type { ApprovalPolicy } from '@procedureos/contracts/work';
import type { HumanIrContext, IrHumanNode } from './ir-types.js';
import { HumanPolicyError } from './policy-error.js';

const OUTCOMES = ['APPROVE', 'REJECT', 'REQUEST_CHANGES'] as const;

/** Slot key of the single approval slot (assignment default). */
export const MAIN_SLOT = 'main';

const roleOf = (ctx: HumanIrContext, key: string) => {
  const role = ctx.roles.find((r) => r.key === key);
  if (role === undefined) throw new HumanPolicyError('ROLE_UNDECLARED', key);
  return role;
};

/** `role-mapping:finance-approvers` and `finance-approvers` both name the mapping. */
export const mappingKeyOf = (binding: string): string => binding.replace(/^role-mapping:/, '');

const stringList = (value: unknown, what: string): string[] => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) {
    throw new HumanPolicyError('APPROVAL_SHAPE_UNKNOWN', what);
  }
  return [...(value as string[])];
};

/**
 * The approval policy of an IR `approval` node (IR config `approverRole`, `mode`, `sod`,
 * `requireCommentOn`) with the defaults of design §3.7. R1 adapts `SINGLE` only; other modes and
 * unknown fields throw so S10 blocks the step instead of the adapter guessing (S11-DR-002).
 * The policy hash is the SHA-256 of the canonical policy without the hash itself.
 */
export function adaptApprovalPolicy(
  nodeId: string,
  config: Readonly<Record<string, unknown>>,
  ctx: HumanIrContext,
): ApprovalPolicy {
  const known = new Set(['approverRole', 'mode', 'quorum', 'sod', 'form', 'requireCommentOn']);
  for (const key of Object.keys(config)) {
    if (!known.has(key)) throw new HumanPolicyError('APPROVAL_FIELD_UNKNOWN', key);
  }
  const mode = typeof config['mode'] === 'string' ? config['mode'].toUpperCase() : 'SINGLE';
  if (mode !== 'SINGLE') throw new HumanPolicyError('APPROVAL_MODE_UNSUPPORTED', mode);
  if (config['quorum'] !== undefined && config['quorum'] !== null) {
    throw new HumanPolicyError('APPROVAL_SHAPE_UNKNOWN', 'quorum');
  }
  const approverRole = config['approverRole'];
  if (typeof approverRole !== 'string') throw new HumanPolicyError('APPROVER_ROLE_MISSING');
  const role = roleOf(ctx, approverRole);

  const sod =
    config['sod'] !== undefined && config['sod'] !== null
      ? (config['sod'] as Record<string, unknown>)
      : {};
  for (const key of Object.keys(sod)) {
    if (key !== 'forbidRequester' && key !== 'forbidPerformersOf') {
      throw new HumanPolicyError('APPROVAL_FIELD_UNKNOWN', `sod.${key}`);
    }
  }
  const forbidRequester = sod['forbidRequester'] !== false;

  const commentOn = stringList(
    config['requireCommentOn'] ?? ['REJECT', 'REQUEST_CHANGES'],
    'requireCommentOn',
  );
  for (const outcome of commentOn) {
    if (!(OUTCOMES as readonly string[]).includes(outcome)) {
      throw new HumanPolicyError('APPROVAL_SHAPE_UNKNOWN', `requireCommentOn.${outcome}`);
    }
  }

  const body = {
    mode: 'SINGLE' as const,
    outcomes: [...OUTCOMES],
    commentRequiredFor: [...new Set(commentOn)].sort() as ApprovalPolicy['commentRequiredFor'],
    slots: [
      {
        slotKey: MAIN_SLOT,
        roleKey: role.key,
        mappingKey: mappingKeyOf(role.mappingKey),
        required: 1,
      },
    ],
    distinctApprovers: true,
    vetoOnReject: true,
    requestChangesResolves: true,
    coversObligationKeys: ctx.obligations
      .filter((o) => o.satisfiedBy.node === nodeId)
      .map((o) => o.id)
      .sort(),
    forbidPerformersOf: [
      ...new Set(stringList(sod['forbidPerformersOf'], 'forbidPerformersOf')),
    ].sort(),
    sod: {
      requesterSelfApproval:
        forbidRequester || ctx.policies.requesterSelfApproval === 'FORBIDDEN'
          ? ('forbidden' as const)
          : ('allowed' as const),
      evidencePerformerSoleApproval:
        ctx.policies.evidencePerformerSoleApproval === 'FORBIDDEN'
          ? ('forbidden' as const)
          : ('allowed' as const),
    },
  };
  return { ...body, policyHash: sha256Canonical(body) };
}

/** The IR approval config of a step: the view's passthrough, else the pinned IR node. */
export function approvalConfigOf(
  passthrough: unknown,
  node: IrHumanNode | undefined,
): Readonly<Record<string, unknown>> {
  const config = passthrough ?? node?.config;
  if (config === null || typeof config !== 'object' || Array.isArray(config)) {
    throw new HumanPolicyError('APPROVAL_POLICY_MISSING');
  }
  return config as Readonly<Record<string, unknown>>;
}
