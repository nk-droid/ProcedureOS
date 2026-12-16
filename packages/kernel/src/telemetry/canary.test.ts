import { describe, expect, it } from 'vitest';
import {
  CANARY_PATTERN,
  CANARY_REQUEST_HEADERS,
  CANARY_TEXT_STYLES,
  Canaries,
  FIT_FORWARDED_TOKEN_HEADERS,
  assertNoCanary,
  canaryAuthorization,
  canaryForwardedTokens,
  canaryHeaders,
  canaryText,
  findCanaries,
  plantCanaries,
  sinkText,
} from './canary.js';

describe('canaries (S02-DR-122)', () => {
  it('mints CANARY_<uuid> values and remembers where each was planted', () => {
    const canaries = new Canaries();
    const value = canaries.next('payload', 'payload.title');
    expect(value).toMatch(CANARY_PATTERN);
    expect(canaries.lookup(value)).toEqual({ value, kind: 'payload', where: 'payload.title' });
    expect(canaries.next('payload', 'payload.title')).not.toBe(value);
    expect(canaries.size).toBe(2);
  });

  it('refuses a source that does not give UUIDs', () => {
    expect(() => new Canaries(() => 'not-a-uuid').next('payload', 'x')).toThrow(/non-UUID/);
  });

  it('carries the canary in every text style', () => {
    const canary = new Canaries().next('payload', 'p');
    for (const style of CANARY_TEXT_STYLES) expect(canaryText(canary, style)).toContain(canary);
  });

  it('plants a canary in every string leaf and, on request, every object key', () => {
    const canaries = new Canaries();
    const planted = plantCanaries(
      canaries,
      { title: 'x', n: 3, items: [{ name: 'y' }], flag: true, none: null },
      'payload',
      { extraKeys: true, maxLength: 60 },
    ) as Record<string, unknown>;
    expect(planted['n']).toBe(3);
    expect(planted['flag']).toBe(true);
    expect(planted['none']).toBeNull();
    const wheres = canaries.planted.map((c) => [c.kind, c.where]);
    expect(wheres).toEqual(
      expect.arrayContaining([
        ['payload', 'payload.title'],
        ['payload', 'payload.items[0].name'],
        ['key', 'payload.<key>'],
        ['key', 'payload.items[0].<key>'],
      ]),
    );
    expect(Object.keys(planted).filter((key) => CANARY_PATTERN.test(key))).toHaveLength(1);
    expect(findCanaries(canaries, { planted })).toHaveLength(canaries.size);
  });

  it('builds forwarded-token, authorization and request headers with canaries', () => {
    const canaries = new Canaries();
    const tokens = canaryForwardedTokens(canaries);
    expect(Object.keys(tokens)).toEqual([...FIT_FORWARDED_TOKEN_HEADERS]);
    expect(canaryAuthorization(canaries)).toMatch(/^Bearer CANARY_/);
    const headers = canaryHeaders(canaries);
    expect(Object.keys(headers)).toEqual([...CANARY_REQUEST_HEADERS]);
    expect(headers['cookie']).toMatch(/^session=CANARY_/);
    expect(canaries.planted.map((c) => c.kind)).toEqual([
      'token',
      'token',
      'token',
      ...CANARY_REQUEST_HEADERS.map(() => 'header'),
    ]);
  });
});

describe('canary detection', () => {
  const canaries = new Canaries();
  const canary = canaries.next('payload', 'payload.title');
  const uuid = canary.slice('CANARY_'.length);

  it('finds a canary whole, upper-cased, without prefix or without hyphens', () => {
    for (const leaked of [
      canary,
      canary.toUpperCase(),
      `id=${uuid}`,
      uuid.replaceAll('-', ''),
      `sha256:abc${uuid.replaceAll('-', '')}def`,
      { nested: [{ deep: `x ${canary} y` }] },
    ]) {
      expect(findCanaries(canaries, { log: leaked })).toEqual([
        expect.objectContaining({ sink: 'log', canary: canaries.lookup(canary) }),
      ]);
    }
  });

  it('keeps a ledger of the canaries several runs planted', () => {
    const run = new Canaries();
    const planted = run.next('header', 'user-agent');
    const ledger = new Canaries().absorb(canaries).absorb(run);
    expect(ledger.size).toBe(canaries.size + 1);
    expect(findCanaries(ledger, { log: planted })[0]?.canary?.where).toBe('user-agent');
  });

  it('finds canaries it did not plant', () => {
    const stray = 'CANARY_ab12cd34-0000-4000-8000-000000000000';
    expect(findCanaries(canaries, { span: stray })).toEqual([
      expect.objectContaining({ sink: 'span', canary: undefined }),
    ]);
  });

  it('reads what JSON leaves out of errors, maps, sets, buffers and bigints', () => {
    const error = new Error('outer', { cause: new Error(`inner ${canary}`) });
    expect(sinkText(error)).toContain(canary);
    expect(sinkText(new Map([['k', canary]]))).toContain(canary);
    expect(sinkText(new Set([canary]))).toContain(canary);
    expect(sinkText(Buffer.from(canary))).toContain(canary);
    expect(sinkText({ n: 10n })).toContain('10');
    const cyclic: Record<string, unknown> = { canary };
    cyclic['self'] = cyclic;
    expect(sinkText(cyclic)).toContain(canary);
  });

  it('lets a sink hold the canaries it may store', () => {
    const people = new Canaries();
    const accountId = people.next('identity', 'principal.accountId');
    const sinks = { audit: { principal_ref: accountId }, logs: [`x ${accountId}`] };
    const exempt = (sink: string) => sink === 'audit';
    expect(findCanaries(people, sinks, exempt).map((f) => f.sink)).toEqual(['logs']);
    expect(() => {
      assertNoCanary(people, { audit: sinks.audit }, exempt);
    }).not.toThrow();
    expect(() => {
      assertNoCanary(people, sinks, exempt);
    }).toThrow(/1 canary trace\(s\) escaped[\s\S]*logs: identity principal.accountId/);
  });

  it('passes clean sinks, including hashes and test file names', () => {
    expect(() => {
      assertNoCanary(canaries, {
        logs: ['{"msg":"command.rejected","principalHash":"9f2c1d"}'],
        stack: 'at canary.property.test.ts:10:5',
      });
    }).not.toThrow();
  });
});
