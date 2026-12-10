import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { buildEventRegistry } from '../event-registry.js';
import type { CorrelationId, PrefixedId, TenantId } from '../ids.js';
import { formatInstant } from '../time.js';
import { CommandRejected, commandRejectedAggregate } from './events.js';

const ULID = '01JF3Z8Q4M7N2P5R6S9T0V1W2X';
const TENANT = `tnt_${ULID}` as TenantId;

const data = {
  command: 'completeStep',
  code: 'HOLD_ACTIVE',
  stage: 'S10',
  target: { type: 'step_execution', id: `stp_${ULID}` },
  principalPseudonym: '0123456789abcdef',
  surface: 'UI_ISSUE_PANEL',
  runId: `run_${ULID}`,
  nodeId: 'inspectBatch',
} as const;

const envelope = {
  eventId: `obx_${ULID}` as PrefixedId<'obx'>,
  tenantId: TENANT,
  aggregate: commandRejectedAggregate(TENANT, data.target),
  occurredAt: formatInstant(new Date('2026-12-16T09:30:00.000Z')),
  correlationId: `cor_${ULID}` as CorrelationId,
  causationId: null,
  dataOrigin: 'LIVE' as const,
};

describe('CommandRejected', () => {
  it('is a registered S02 event', () => {
    expect(buildEventRegistry([CommandRejected]).has('CommandRejected@1')).toBe(true);
  });

  it('accepts the design field list', () => {
    expect(() => CommandRejected.build({ ...envelope, data })).not.toThrow();
  });

  it('accepts a tenant-level rejection with only the required fields', () => {
    const required = {
      command: data.command,
      code: data.code,
      stage: data.stage,
      principalPseudonym: data.principalPseudonym,
      surface: data.surface,
    };
    expect(() =>
      CommandRejected.build({
        ...envelope,
        aggregate: commandRejectedAggregate(TENANT),
        data: required,
      }),
    ).not.toThrow();
  });

  it.each([
    ['an extra field', { payload: { secret: 'x' } }],
    ['an accountId', { accountId: '5b10ac8d82e05b22cc7d4ef5' }],
    ['an uppercase pseudonym', { principalPseudonym: '0123456789ABCDEF' }],
    ['a short pseudonym', { principalPseudonym: '0123' }],
    ['an unknown code', { code: 'TEAPOT' }],
    ['an unauthenticated stage', { stage: 'S1' }],
    ['an unknown surface', { surface: 'EMAIL' }],
    ['a non-run runId', { runId: `stp_${ULID}` }],
    ['an extra target field', { target: { ...data.target, revision: 3 } }],
  ])('rejects %s', (_label, patch) => {
    expect(() =>
      CommandRejected.build({ ...envelope, data: { ...data, ...patch } } as never),
    ).toThrow(z.ZodError);
  });
});

describe('commandRejectedAggregate', () => {
  it('uses the target, or the tenant at revision 0', () => {
    expect(commandRejectedAggregate(TENANT)).toEqual({ type: 'tenant', id: TENANT, revision: 0 });
    expect(commandRejectedAggregate(TENANT, data.target)).toEqual({ ...data.target, revision: 0 });
  });
});
