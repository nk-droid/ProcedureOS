import { describe, expect, it } from 'vitest';
import type { HumanStepView } from '@procedureos/contracts';
import { adaptHumanNode } from './ir-adapter.js';
import type { HumanIrContext } from './ir-types.js';
import { HumanPolicyError } from './policy-error.js';

type StepInput = Pick<HumanStepView, 'nodeId' | 'nodeType' | 'node' | 'procedure'>;

const procedure = {
  procedureId: 'prc_01JF0000000000000000000000',
  procedureKey: 'manufacturing.scoped-supplier-qualification',
  versionId: 'pv_01JF0000000000000000000000',
  versionLabel: '1.0.0',
  displayName: 'Scoped supplier qualification',
} as HumanStepView['procedure'];

/** The reference package's roles, policies and obligations, as the compiler emits them. */
const ctx: HumanIrContext = {
  roles: [
    { key: 'financeApprover', mappingKey: 'role-mapping:finance-approvers' },
    { key: 'qualityReviewer', mappingKey: 'role-mapping:supplier-quality' },
    { key: 'controlOwner', mappingKey: 'role-mapping:qualification-control-owner' },
    { key: 'inspector', mappingKey: 'role-mapping:inspectors' },
  ],
  policies: { requesterSelfApproval: 'FORBIDDEN', evidencePerformerSoleApproval: 'FORBIDDEN' },
  obligations: [
    { id: 'financeApproval', satisfiedBy: { node: 'financeApproval' } },
    { id: 'independentQuality', satisfiedBy: { node: 'qualityReview' } },
    { id: 'restrictedDisposition', satisfiedBy: { node: 'approveRestrictedDisposition' } },
    { id: 'containment', satisfiedBy: { node: 'collectContainment' } },
  ],
  forms: [
    {
      ref: 'inspection',
      contentHash: `sha256:${'1'.repeat(64)}`,
      normalized: {
        id: 'inspection',
        fields: [
          {
            key: 'result',
            type: 'enum',
            values: ['PASS', 'FAIL'],
            required: true,
            label: 'Result',
          },
          { key: 'notes', type: 'string', label: 'Notes', validation: { maxLength: 200 } },
        ],
      },
    },
  ],
};

const approval = (nodeId: string, config: Record<string, unknown>): StepInput => ({
  nodeId,
  nodeType: 'approval',
  procedure,
  node: { approval: config } as unknown as StepInput['node'],
});

const humanTask = (extra: Record<string, unknown> = {}): StepInput => ({
  nodeId: 'inspectBatch',
  nodeType: 'human_task',
  procedure,
  node: { assignment: { role: 'inspector' }, ...extra } as unknown as StepInput['node'],
});

describe('approval nodes', () => {
  it('adapts financeApproval with its role, covered obligation and SoD policy', () => {
    const { approval: policy } = adaptHumanNode(
      approval('financeApproval', {
        approverRole: 'financeApprover',
        mode: 'SINGLE',
        sod: { forbidRequester: true, forbidPerformersOf: [] },
        requireCommentOn: ['REJECT', 'REQUEST_CHANGES'],
      }),
      ctx,
    );
    expect(policy).toMatchObject({
      mode: 'SINGLE',
      slots: [
        {
          slotKey: 'main',
          roleKey: 'financeApprover',
          mappingKey: 'finance-approvers',
          required: 1,
        },
      ],
      outcomes: ['APPROVE', 'REJECT', 'REQUEST_CHANGES'],
      commentRequiredFor: ['REJECT', 'REQUEST_CHANGES'],
      distinctApprovers: true,
      coversObligationKeys: ['financeApproval'],
      sod: { requesterSelfApproval: 'forbidden', evidencePerformerSoleApproval: 'forbidden' },
    });
  });

  it('adapts qualityReview and approveRestrictedDisposition', () => {
    const quality = adaptHumanNode(
      approval('qualityReview', { approverRole: 'qualityReviewer', mode: 'SINGLE' }),
      ctx,
    ).approval;
    expect(quality?.slots[0]?.mappingKey).toBe('supplier-quality');
    expect(quality?.coversObligationKeys).toEqual(['independentQuality']);
    const restricted = adaptHumanNode(
      approval('approveRestrictedDisposition', {
        approverRole: 'controlOwner',
        mode: 'SINGLE',
        sod: { forbidRequester: true, forbidPerformersOf: ['collectContainment'] },
      }),
      ctx,
    ).approval;
    expect(restricted?.forbidPerformersOf).toEqual(['collectContainment']);
    expect(restricted?.coversObligationKeys).toEqual(['restrictedDisposition']);
  });

  it('gives the same policy hash across runs and a different one when the policy changes', () => {
    const step = approval('financeApproval', { approverRole: 'financeApprover', mode: 'SINGLE' });
    const a = adaptHumanNode(step, ctx).approval?.policyHash;
    expect(adaptHumanNode(step, ctx).approval?.policyHash).toBe(a);
    const other = approval('financeApproval', {
      approverRole: 'financeApprover',
      mode: 'SINGLE',
      requireCommentOn: ['REJECT'],
    });
    expect(adaptHumanNode(other, ctx).approval?.policyHash).not.toBe(a);
  });

  it('defaults requester self-approval to forbidden even when the procedure allows it', () => {
    const lax = {
      ...ctx,
      policies: { ...ctx.policies, requesterSelfApproval: 'ALLOWED' as const },
    };
    const step = approval('financeApproval', { approverRole: 'financeApprover' });
    expect(adaptHumanNode(step, lax).approval?.sod.requesterSelfApproval).toBe('forbidden');
    const off = approval('financeApproval', {
      approverRole: 'financeApprover',
      sod: { forbidRequester: false },
    });
    expect(adaptHumanNode(off, lax).approval?.sod.requesterSelfApproval).toBe('allowed');
  });

  it('fails closed on modes, roles and fields it does not understand', () => {
    const attempt = (config: Record<string, unknown>) => () =>
      adaptHumanNode(approval('financeApproval', config), ctx);
    expect(attempt({ approverRole: 'financeApprover', mode: 'QUORUM', quorum: 2 })).toThrow(
      HumanPolicyError,
    );
    expect(attempt({ approverRole: 'financeApprover', mode: 'SEQUENTIAL' })).toThrow(
      /APPROVAL_MODE_UNSUPPORTED/,
    );
    expect(attempt({ approverRole: 'nobody' })).toThrow(/ROLE_UNDECLARED/);
    expect(attempt({})).toThrow(/APPROVER_ROLE_MISSING/);
    expect(attempt({ approverRole: 'financeApprover', surprise: 1 })).toThrow(
      /APPROVAL_FIELD_UNKNOWN/,
    );
    expect(attempt({ approverRole: 'financeApprover', requireCommentOn: ['MAYBE'] })).toThrow(
      HumanPolicyError,
    );
  });

  it('takes the policy from the pinned IR node when the view carries none', () => {
    const step: StepInput = {
      nodeId: 'financeApproval',
      nodeType: 'approval',
      procedure,
      node: {} as StepInput['node'],
    };
    const withNode: HumanIrContext = {
      ...ctx,
      node: {
        id: 'financeApproval',
        type: 'approval',
        config: { approverRole: 'financeApprover' },
      },
    };
    expect(adaptHumanNode(step, withNode).approval?.slots[0]?.roleKey).toBe('financeApprover');
    expect(() => adaptHumanNode(step, ctx)).toThrow(/APPROVAL_POLICY_MISSING/);
  });
});

describe('human tasks', () => {
  it('maps a role queue to a role assignment that auto-assigns a single member', () => {
    expect(adaptHumanNode(humanTask(), ctx).assignment).toEqual({
      kind: 'ROLE',
      roleKey: 'inspector',
      mappingKey: 'inspectors',
      autoAssignSingleMember: true,
    });
  });

  it('maps requester and from-input strategies', () => {
    expect(
      adaptHumanNode(humanTask({ assignment: { role: 'inspector', strategy: 'REQUESTER' } }), ctx)
        .assignment,
    ).toEqual({ kind: 'REQUESTER' });
    expect(
      adaptHumanNode(
        humanTask({
          assignment: {
            role: 'inspector',
            strategy: 'FROM_INPUT',
            fromInput: { refs: ['inputs.owner'] },
          },
        }),
        ctx,
      ).assignment,
    ).toEqual({ kind: 'VARIABLE', variable: 'inputs.owner' });
  });

  it('fails closed on an unknown strategy, an undeclared role or a malformed due', () => {
    expect(() =>
      adaptHumanNode(
        humanTask({ assignment: { role: 'inspector', strategy: 'ROUND_ROBIN' } }),
        ctx,
      ),
    ).toThrow(/ASSIGNMENT_STRATEGY_UNKNOWN/);
    expect(() => adaptHumanNode(humanTask({ assignment: { role: 'ghost' } }), ctx)).toThrow(
      /ROLE_UNDECLARED/,
    );
    expect(() => adaptHumanNode(humanTask({ dueIn: 'tomorrow' }), ctx)).toThrow(/DUE_MALFORMED/);
    expect(() => adaptHumanNode(humanTask({ assignment: null }), ctx)).toThrow(
      /ASSIGNMENT_MISSING/,
    );
  });
});

describe('forms', () => {
  const formRef = {
    formKey: 'inspection',
    formVersion: '1',
    definitionHash: `sha256:${'1'.repeat(64)}`,
  };

  it('materializes the form deterministically', () => {
    const a = adaptHumanNode(humanTask({ form: formRef }), ctx).form;
    const b = adaptHumanNode(humanTask({ form: formRef }), ctx).form;
    expect(a).toEqual(b);
    expect(a?.formKey).toBe(`ir:${procedure.versionId}:inspectBatch`);
    expect(a?.definitionHash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(a?.formVersion).toBe(a?.definitionHash.slice(7, 19));
    expect(a?.definition.fields.map((f) => [f.key, f.type, f.required])).toEqual([
      ['result', 'ENUM', true],
      ['notes', 'STRING', false],
    ]);
    expect(a?.definition.fields[0]?.constraints?.values).toEqual(['PASS', 'FAIL']);
  });

  it('fails closed on a hash drift, a missing form or an unknown field type', () => {
    expect(() =>
      adaptHumanNode(
        humanTask({ form: { ...formRef, definitionHash: `sha256:${'2'.repeat(64)}` } }),
        ctx,
      ),
    ).toThrow(/FORM_HASH_MISMATCH/);
    expect(() =>
      adaptHumanNode(humanTask({ form: { ...formRef, formKey: 'other' } }), ctx),
    ).toThrow(/FORM_NOT_IN_IR/);
    const odd: HumanIrContext = {
      ...ctx,
      forms: [
        {
          ref: 'inspection',
          contentHash: formRef.definitionHash,
          normalized: { id: 'inspection', fields: [{ key: 'blob', type: 'object' }] },
        },
      ],
    };
    expect(() => adaptHumanNode(humanTask({ form: formRef }), odd)).toThrow(
      /FORM_FIELD_TYPE_UNKNOWN/,
    );
  });
});
