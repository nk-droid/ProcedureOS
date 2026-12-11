import { describe, expect, it } from 'vitest';
import { CLIENT_IDENTITY_FIELDS, stripClientIdentityFields } from './identity-fields.js';

describe('stripClientIdentityFields (S02-DR-008, identity-strip)', () => {
  it('removes every identity field from the envelope top level and the body top level', () => {
    const attack = Object.fromEntries(CLIENT_IDENTITY_FIELDS.map((f) => [f, `evil-${f}`]));
    const result = stripClientIdentityFields(
      { command: 'x', ...attack, payload: { title: 'kept', ...attack } },
      { bodyKey: 'payload' },
    );
    expect(result.envelope).toEqual({ command: 'x', payload: { title: 'kept' } });
    expect(result.stripped).toEqual([
      ...CLIENT_IDENTITY_FIELDS,
      ...CLIENT_IDENTITY_FIELDS.map((f) => `payload.${f}`),
    ]);
  });

  it('keeps allow-listed body fields but never allow-lists the envelope top level', () => {
    const result = stripClientIdentityFields(
      { accountId: 'caller', params: { accountId: 'assignee', tenantId: 't' } },
      { bodyKey: 'params', allowList: ['accountId'] },
    );
    expect(result.envelope).toEqual({ params: { accountId: 'assignee' } });
    expect(result.stripped).toEqual(['accountId', 'params.tenantId']);
  });

  it('leaves nested objects alone and does not modify the input', () => {
    const input = { payload: { step: { accountId: 'nested' } }, tenantId: 't' };
    const result = stripClientIdentityFields(input, { bodyKey: 'payload' });
    expect(result.envelope).toEqual({ payload: { step: { accountId: 'nested' } } });
    expect(input.tenantId).toBe('t');
  });

  it('passes non-object envelopes and bodies through', () => {
    expect(stripClientIdentityFields(null, { bodyKey: 'payload' })).toEqual({
      envelope: null,
      stripped: [],
    });
    expect(stripClientIdentityFields([1], { bodyKey: 'payload' }).stripped).toEqual([]);
    expect(
      stripClientIdentityFields({ payload: ['tenantId'] }, { bodyKey: 'payload' }).envelope,
    ).toEqual({ payload: ['tenantId'] });
  });

  it('does not treat a __proto__ key as an identity field or pollute prototypes', () => {
    const input = JSON.parse('{"__proto__": {"tenantId": "x"}, "payload": {}}') as unknown;
    const result = stripClientIdentityFields(input, { bodyKey: 'payload' });
    expect(result.stripped).toEqual([]);
    expect(Object.getPrototypeOf(result.envelope)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>)['tenantId']).toBeUndefined();
  });
});
