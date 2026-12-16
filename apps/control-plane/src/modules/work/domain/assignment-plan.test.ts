import { describe, expect, it } from 'vitest';
import type { Instant } from '@procedureos/contracts';
import { planAssignment } from './assignment-plan.js';
import { dueAt } from './due-dates.js';
import { HumanPolicyError } from './policy-error.js';

const role = { kind: 'ROLE', roleKey: 'inspector', mappingKey: 'inspectors' } as const;
const two = [{ accountId: 'a' }, { accountId: 'b' }];

describe('planAssignment', () => {
  it('opens a pool to two or more members', () => {
    expect(planAssignment({ policy: role, candidates: two, variables: {} })).toEqual({
      kind: 'POOL',
      candidateCount: 2,
    });
  });

  it('assigns the one member only when the policy auto-assigns', () => {
    const one = [{ accountId: 'a' }];
    expect(planAssignment({ policy: role, candidates: one, variables: {} }).kind).toBe('POOL');
    expect(
      planAssignment({
        policy: { ...role, autoAssignSingleMember: true },
        candidates: one,
        variables: {},
      }),
    ).toEqual({ kind: 'USER', accountId: 'a' });
  });

  it('has no plan without candidates', () => {
    expect(planAssignment({ policy: role, candidates: [], variables: {} })).toMatchObject({
      kind: 'NONE',
    });
  });

  it('names the requester, and has no plan without one', () => {
    expect(
      planAssignment({
        policy: { kind: 'REQUESTER' },
        candidates: [],
        requesterAccountId: 'r',
        variables: {},
      }),
    ).toEqual({ kind: 'USER', accountId: 'r' });
    expect(
      planAssignment({ policy: { kind: 'REQUESTER' }, candidates: [], variables: {} }).kind,
    ).toBe('NONE');
  });

  it('reads a variable by reference or by its last segment, and only accepts account IDs', () => {
    const policy = { kind: 'VARIABLE', variable: 'inputs.owner' } as const;
    expect(planAssignment({ policy, candidates: [], variables: { owner: 'account-9' } })).toEqual({
      kind: 'USER',
      accountId: 'account-9',
    });
    expect(
      planAssignment({ policy, candidates: [], variables: { 'inputs.owner': 'account-9' } }).kind,
    ).toBe('USER');
    for (const owner of [7, 'not an account!', '', null]) {
      expect(planAssignment({ policy, candidates: [], variables: { owner } }).kind).toBe('NONE');
    }
  });
});

describe('dueAt', () => {
  const now = '2026-12-10T12:00:00.000Z' as Instant;

  it('adds weeks, days, hours, minutes and seconds', () => {
    expect(dueAt(now, 'PT48H')).toBe('2026-12-12T12:00:00.000Z');
    expect(dueAt(now, 'P1W')).toBe('2026-12-17T12:00:00.000Z');
    expect(dueAt(now, 'P1DT1H30M15S')).toBe('2026-12-11T13:30:15.000Z');
  });

  it('refuses calendar units and empty durations', () => {
    for (const bad of ['P1M', 'P1Y', 'PT0S', 'tomorrow']) {
      expect(() => dueAt(now, bad)).toThrow(HumanPolicyError);
    }
  });
});
