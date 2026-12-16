import { parseIsoDuration } from '@procedureos/contracts';
import type { HumanStepView } from '@procedureos/contracts';
import type { ApprovalPolicy, AssignmentPolicy, FormDefinition } from '@procedureos/contracts/work';
import { adaptApprovalPolicy, approvalConfigOf, mappingKeyOf } from './approval-policy.js';
import { adaptForm, formDefinitionHash } from './form-adapter.js';
import type { HumanIrContext, IrAssignment } from './ir-types.js';
import { HumanPolicyError } from './policy-error.js';

export type AdaptedForm = {
  readonly formKey: string;
  readonly formVersion: string;
  readonly definition: FormDefinition;
  readonly definitionHash: string;
};

export type AdaptedHumanNode = {
  readonly nodeType: HumanStepView['nodeType'];
  readonly assignment?: AssignmentPolicy;
  readonly approval?: ApprovalPolicy;
  readonly form?: AdaptedForm;
  readonly dueIn?: string;
};

type AdaptInput = Pick<HumanStepView, 'nodeId' | 'nodeType' | 'node' | 'procedure'>;

function adaptAssignment(raw: unknown, ctx: HumanIrContext): AssignmentPolicy {
  if (raw === null || typeof raw !== 'object') throw new HumanPolicyError('ASSIGNMENT_MISSING');
  const a = raw as IrAssignment;
  if (typeof a.role !== 'string') throw new HumanPolicyError('ASSIGNMENT_SHAPE_UNKNOWN', 'role');
  const strategy = (a.strategy ?? 'ROLE_QUEUE').toUpperCase();
  if (strategy === 'ROLE_QUEUE') {
    const role = ctx.roles.find((r) => r.key === a.role);
    if (role === undefined) throw new HumanPolicyError('ROLE_UNDECLARED', a.role);
    return {
      kind: 'ROLE',
      roleKey: role.key,
      mappingKey: mappingKeyOf(role.mappingKey),
      autoAssignSingleMember: true,
    };
  }
  if (strategy === 'REQUESTER') return { kind: 'REQUESTER' };
  if (strategy === 'FROM_INPUT') {
    const refs = a.fromInput?.refs ?? [];
    const [variable] = refs;
    if (refs.length !== 1 || variable === undefined) {
      throw new HumanPolicyError('ASSIGNMENT_SHAPE_UNKNOWN', 'fromInput');
    }
    return { kind: 'VARIABLE', variable };
  }
  throw new HumanPolicyError('ASSIGNMENT_STRATEGY_UNKNOWN', strategy);
}

function adaptFormFor(step: AdaptInput, ctx: HumanIrContext): AdaptedForm | undefined {
  const ref = step.node.form;
  if (ref === undefined) return undefined;
  const found = ctx.forms.find(
    (f) => f.ref === ref.formKey || f.ref === `form:${ref.formKey}@${ref.formVersion}`,
  );
  if (found === undefined) throw new HumanPolicyError('FORM_NOT_IN_IR', ref.formKey);
  if (found.contentHash !== ref.definitionHash) {
    throw new HumanPolicyError('FORM_HASH_MISMATCH', ref.formKey);
  }
  const definition = adaptForm(ref.formKey, found.normalized);
  const definitionHash = formDefinitionHash(definition);
  return {
    formKey: `ir:${step.procedure.versionId}:${step.nodeId}`,
    formVersion: definitionHash.slice('sha256:'.length, 'sha256:'.length + 12),
    definition,
    definitionHash,
  };
}

/**
 * Adapts a human step's IR policies (T11-003): assignment, approval, form and due duration. Pure
 * and deterministic: the same IR gives the same `policyHash` and form hash. Anything it does not
 * understand throws {@link HumanPolicyError}; nothing is guessed.
 */
export function adaptHumanNode(step: AdaptInput, ctx: HumanIrContext): AdaptedHumanNode {
  const dueIn = step.node.dueIn ?? ctx.node?.due ?? undefined;
  if (dueIn !== undefined && !parseIsoDuration(dueIn).ok) {
    throw new HumanPolicyError('DUE_MALFORMED', dueIn);
  }
  const form = adaptFormFor(step, ctx);
  const base = {
    nodeType: step.nodeType,
    ...(dueIn === undefined ? {} : { dueIn }),
    ...(form === undefined ? {} : { form }),
  };
  if (step.nodeType === 'approval') {
    const config = approvalConfigOf(step.node.approval, ctx.node);
    return { ...base, approval: adaptApprovalPolicy(step.nodeId, config, ctx) };
  }
  return {
    ...base,
    assignment: adaptAssignment(step.node.assignment ?? ctx.node?.assignment, ctx),
  };
}
