import { describe, expect, it } from 'vitest';
import { deadNodes } from '../../src/graph/dead-path.js';
import { currentStep } from '../../src/graph/tokens.js';
import { EXCEPTION_TOKENS, chooseEdge } from '../../src/graph/traverse.js';
import { nodeById } from '../../src/ir/adapter.js';
import type { RuntimeNode } from '../../src/types/ir-view.js';
import { referenceIr } from '../support/reference.js';
import { stepRow, stepsOf } from '../support/state.js';

const ir = referenceIr();
const nodes = nodeById(ir);
const node = (id: string): RuntimeNode => {
  const found = nodes.get(id);
  if (found === undefined) throw new Error(`no node ${id}`);
  return found;
};
const passed = { start: 'COMPLETED', triage: 'COMPLETED', route: 'COMPLETED' } as const;

describe('graph traversal and dead paths (T10-010)', () => {
  it('skips the enhanced branch on the STANDARD route (F-NORMAL)', () => {
    const steps = stepsOf(ir, { ...passed, standard: 'READY' }, { route: 'STANDARD' });
    expect([...deadNodes(ir, steps)].sort()).toEqual([
      'collectContainment',
      'enhanced',
      'held',
      'qualityApproval',
      'review',
    ]);
  });

  it('keeps a node reachable from the live branch even when another branch was not taken', () => {
    const steps = stepsOf(ir, { ...passed, collectContainment: 'ASSIGNED' }, { route: 'ENHANCED' });
    const dead = deadNodes(ir, steps);
    expect(dead.has('held')).toBe(false);
    expect(dead.has('enhanced')).toBe(false);
    expect([...dead].sort()).toEqual(['review', 'standard']);
  });

  it('reports no dead node before the graph starts', () => {
    expect(deadNodes(ir, stepsOf(ir, {})).size).toBe(0);
  });

  it('follows the route edge of a rule decision and never guesses a missing route', () => {
    const route = node('route');
    expect(chooseEdge(ir, route, 'ENHANCED', () => 'FALSE')?.to).toBe('collectContainment');
    expect(chooseEdge(ir, route, 'STANDARD', () => 'FALSE')?.to).toBe('standard');
    expect(chooseEdge(ir, route, null, () => 'TRUE')).toBeNull();
    expect(chooseEdge(ir, route, 'NOT_A_ROUTE', () => 'TRUE')).toBeNull();
  });

  it('takes the first TRUE guard of a condition decision, never an UNKNOWN one', () => {
    const triage = node('triage');
    expect(chooseEdge(ir, triage, null, (e) => (e.id === 't03' ? 'TRUE' : 'FALSE'))?.id).toBe(
      't03',
    );
    expect(chooseEdge(ir, triage, null, () => 'TRUE')?.id).toBe('t02');
    expect(chooseEdge(ir, triage, null, () => 'UNKNOWN')).toBeNull();
  });

  it('routes approval REJECT to the exception path and evidence COMPLETED onwards', () => {
    expect(chooseEdge(ir, node('qualityApproval'), 'REJECT', () => 'FALSE')?.to).toBe('held');
    expect(EXCEPTION_TOKENS).toContain('REJECT');
    expect(chooseEdge(ir, node('collectContainment'), null, () => 'FALSE')?.to).toBe(
      'qualityApproval',
    );
    expect(chooseEdge(ir, node('start'), null, () => 'FALSE')?.to).toBe('triage');
  });

  it('picks the latest attempt that was not superseded', () => {
    const first = stepRow(ir, 'collectContainment', 'COMPLETED', {
      supersededByStepId: 'stp_SECOND',
    });
    const second = stepRow(ir, 'collectContainment', 'READY', {
      stepId: 'stp_SECOND',
      attempt: 2,
    });
    expect(currentStep([first, second], 'collectContainment')?.stepId).toBe('stp_SECOND');
    expect(currentStep([first], 'collectContainment')).toBeUndefined();
  });
});
