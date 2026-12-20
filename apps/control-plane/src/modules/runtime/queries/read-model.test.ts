import type { BlockReason, CapabilityMap, Instant, Tx } from '@procedureos/contracts';
import { trustedContext } from '@procedureos/kernel/testing';
import { describe, expect, it } from 'vitest';
import { activeSteps, viewerOf, visibleBlockReasons } from './read-model.js';
import type { RuntimeQueryAuthz } from './read-model.js';

const trusted = trustedContext({ tenantId: 'tnt_01JF0000000000000000000001' });
const runId = 'run_01JF0000000000000000000001';
const reason: BlockReason = {
  code: 'HOLD_ACTIVE',
  messageKey: 'pos.runtime.block.holdActive',
  nextAction: 'AWAIT_HOLD_RELEASE',
  refs: { holdIds: ['hld_01JF0000000000000000000001'], obligationIds: [] },
};
type Actions = CapabilityMap['resources'][number]['actions'];
const caps = (
  tenant: CapabilityMap['tenant'],
  actions: Actions = {},
): Pick<RuntimeQueryAuthz, 'getMyCapabilities'> => ({
  getMyCapabilities: () =>
    Promise.resolve({
      policyVersionId: 'pol-1',
      evaluatedAt: '2026-12-10T12:00:00.000Z' as Instant,
      principal: 'account-0001',
      tenant,
      resources: [{ ref: { kind: 'EXECUTION', id: runId }, actions }],
      omittedCount: 0,
    }),
});

/** The caller's open transaction; nothing here reads through it. */
const tx = {} as Tx;

describe('runtime read model (T10-025)', () => {
  it('fails closed when S03 cannot answer: no action allowed, hold IDs hidden', async () => {
    const viewer = await viewerOf(
      { getMyCapabilities: () => Promise.reject(new Error('S03 down')) },
      tx,
      trusted,
      runId,
    );
    expect(viewer.allowed('execution.read')).toBe(false);
    expect(visibleBlockReasons([reason], viewer)).toEqual([
      { ...reason, refs: { obligationIds: [] } },
    ]);
  });

  it('shows hold IDs with procedure.read, the HOLD read permission', async () => {
    const viewer = await viewerOf(caps({ 'procedure.read': 'ALLOWED' }), tx, trusted, runId);
    expect(visibleBlockReasons([reason], viewer)).toEqual([reason]);
  });

  it('prefers the resource capability over the tenant one', async () => {
    const viewer = await viewerOf(
      caps({ 'execution.read': 'ALLOWED' }, {
        'execution.read': { state: 'SOD_BLOCKED' },
      } as never),
      tx,
      trusted,
      runId,
    );
    expect(viewer.allowed('execution.read')).toBe(false);
    expect(viewer.seesHolds).toBe(false);
  });

  it('lists a locked controlled service action but no other locked step (SEQ-07)', () => {
    const step = (nodeType: string, state: string, supersededByStepId: string | null = null) =>
      ({ nodeId: nodeType, nodeType, state, supersededByStepId }) as never;
    const listed = activeSteps([
      step('service_action', 'LOCKED'),
      step('approval', 'LOCKED'),
      step('service_action', 'COMPLETED'),
      step('service_action', 'LOCKED', 'stp_next'),
      step('human_task', 'ASSIGNED'),
    ]);
    expect(listed.map((s) => [s.nodeType, s.state])).toEqual([
      ['service_action', 'LOCKED'],
      ['human_task', 'ASSIGNED'],
    ]);
  });
});
