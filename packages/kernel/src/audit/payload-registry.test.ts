import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import { AUDIT_PAYLOAD_MAX_BYTES, AuditPayloadRegistry } from './payload-registry.js';

/** T02-026: audit payload registry (S02-DR-071). */
describe('AuditPayloadRegistry', () => {
  it('versions registrations per action and validates against the latest', () => {
    const registry = new AuditPayloadRegistry();
    expect(registry.register('procedures.publish', z.object({ note: z.string().max(10) }))).toBe(
      'procedures.publish@1',
    );
    expect(
      registry.register('procedures.publish', z.strictObject({ reason: z.string().max(10) })),
    ).toBe('procedures.publish@2');
    expect(registry.check('procedures.publish', { reason: 'ok' })).toEqual({
      ok: true,
      schema: 'procedures.publish@2',
      payload: { reason: 'ok' },
    });
    expect(registry.check('procedures.publish', { note: 'v1 shape' })).toEqual({
      ok: false,
      reason: 'INVALID',
    });
    expect(registry.entries().map(([key]) => key)).toEqual([
      'procedures.publish@1',
      'procedures.publish@2',
    ]);
  });

  it('stores the parsed output, so unknown keys of a non-strict schema are dropped', () => {
    const registry = new AuditPayloadRegistry();
    registry.register('runs.start', z.object({ step: z.number() }));
    expect(registry.check('runs.start', { step: 1, secret: 'x' })).toMatchObject({
      payload: { step: 1 },
    });
  });

  it('rejects unregistered actions and payloads over 8 KiB canonical', () => {
    const registry = new AuditPayloadRegistry();
    registry.register('notes.add', z.object({ text: z.string() }));
    expect(registry.check('notes.remove', {})).toEqual({ ok: false, reason: 'UNREGISTERED' });
    const atLimit = { text: 'x'.repeat(AUDIT_PAYLOAD_MAX_BYTES - '{"text":""}'.length) };
    expect(registry.check('notes.add', atLimit).ok).toBe(true);
    expect(registry.check('notes.add', { text: `${atLimit.text}x` })).toEqual({
      ok: false,
      reason: 'TOO_LARGE',
    });
  });

  it('refuses malformed action names', () => {
    const registry = new AuditPayloadRegistry();
    expect(() => registry.register('Procedures.Publish', z.object({}))).toThrow(
      expect.objectContaining({ invariant: 'audit.invalid_action' }),
    );
  });
});
