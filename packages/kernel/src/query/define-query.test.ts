import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AUTHENTICATED_ONLY } from '../pipeline/definition-checks.js';
import { QueryDefinitionError, defineQuery } from './define-query.js';
import type { ListPage, QuerySpec } from './define-query.js';
import { keysetSql } from './keyset.js';
import { QueryRegistry } from './registry.js';

const params = z.strictObject({ status: z.string().optional(), accountId: z.string().optional() });
const item = z.strictObject({ id: z.string(), title: z.string(), rank: z.number() });
type Item = z.infer<typeof item>;

const list = (overrides: Partial<QuerySpec<typeof params, Item, 'LIST'>> = {}) =>
  defineQuery({
    name: 'listProcedures',
    params,
    kind: 'LIST',
    result: item,
    permission: 'procedure.read',
    sort: { keys: ['title'], direction: 'asc' },
    handler: () => Promise.resolve([]),
    ...overrides,
  });

function problem(build: () => unknown): string {
  try {
    build();
    return 'no error';
  } catch (error) {
    expect(error).toBeInstanceOf(QueryDefinitionError);
    return (error as Error).message;
  }
}

describe('defineQuery (S02-DR-034)', () => {
  it('applies defaults and freezes the definition', () => {
    const q = list();
    expect(Object.isFrozen(q)).toBe(true);
    expect(q).toMatchObject({
      kind: 'LIST',
      tenantBinding: 'REQUIRED',
      allowedPrincipals: ['USER', 'AGENT_ON_BEHALF_OF_USER'],
      auditRead: false,
      timeoutMs: 5_000,
      controlled: false,
    });
    expect(q.cursorKey({ id: 'prc_1', title: 'Line', rank: 2 })).toEqual(['Line', 'prc_1']);
    const custom = list({ cursorKey: (i) => [i.rank, i.id] });
    expect(custom.cursorKey({ id: 'prc_1', title: 'Line', rank: 2 })).toEqual([2, 'prc_1']);
  });

  const OPTIONAL_GET = {
    tenantBinding: 'OPTIONAL',
    permission: AUTHENTICATED_ONLY,
    kind: 'GET',
    sort: undefined,
  };

  it.each<[string, Record<string, unknown>, string]>([
    ['bad name', { name: 'List-Procedures' }, 'name must be lowerCamel'],
    ['loose params', { params: z.object({}) }, 'params must be a strict object'],
    ['unknown kind', { kind: 'FIND' }, 'kind must be GET or LIST'],
    ['unknown permission', { permission: 'procedure.peek' }, 'catalog permission key'],
    ['no sort on LIST', { sort: undefined }, 'needs sort'],
    ['sort by id', { sort: { keys: ['id'], direction: 'asc' } }, 'other than id'],
    ['duplicate sort', { sort: { keys: ['a', 'a'], direction: 'asc' } }, 'duplicates'],
    ['bad direction', { sort: { keys: ['a'], direction: 'up' } }, 'asc or desc'],
    ['sort on GET', { kind: 'GET' }, 'LIST queries only'],
    ['optional binding with permission', { tenantBinding: 'OPTIONAL' }, 'AUTHENTICATED_ONLY'],
    [
      'optional binding on LIST',
      { tenantBinding: 'OPTIONAL', permission: AUTHENTICATED_ONLY },
      'GET queries only',
    ],
    [
      'optional binding with audit',
      { ...OPTIONAL_GET, auditRead: true },
      'no resource, flag or READ audit',
    ],
    [
      'optional binding with a flag',
      { ...OPTIONAL_GET, flag: 'pos.designer.aiDrafts' },
      'no resource, flag or READ audit',
    ],
    ['long timeout', { timeoutMs: 30_001 }, 'timeoutMs'],
    ['bad flag', { flag: 'designer' }, 'flag key'],
    ['identity field not in params', { identityFieldAllowList: ['roles'] }, 'not in params'],
  ])('rejects %s', (_name, overrides, message) => {
    expect(problem(() => list(overrides as never))).toContain(message);
  });

  it('accepts identity fields that params declare', () => {
    expect(list({ identityFieldAllowList: ['accountId'] }).identityFieldAllowList).toEqual([
      'accountId',
    ]);
  });
});

describe('keysetSql', () => {
  const page = (after: ListPage['after'], direction: 'asc' | 'desc' = 'asc'): ListPage => ({
    limit: 50,
    fetch: 51,
    after,
    sort: { keys: ['title', 'rank'], direction },
  });

  it('orders by the sort columns and id, and resumes after the cursor key', () => {
    expect(keysetSql(page(null), ['p.title', 'p.rank', 'p.id'])).toEqual({
      where: null,
      orderBy: '"p"."title" ASC, "p"."rank" ASC, "p"."id" ASC',
      params: [],
    });
    expect(keysetSql(page(['Line', 2, 'prc_1'], 'desc'), ['title', 'rank', 'id'], 3)).toEqual({
      where: '("title", "rank", "id") < ($3, $4, $5)',
      orderBy: '"title" DESC, "rank" DESC, "id" DESC',
      params: ['Line', 2, 'prc_1'],
    });
  });

  it('refuses mismatched columns and cursor keys', () => {
    expect(() => keysetSql(page(null), ['title', 'id'])).toThrow('keyset needs 3 columns');
    expect(() => keysetSql(page(['x', 'y']), ['title', 'rank', 'id'])).toThrow(
      'does not match the sort',
    );
    expect(() => keysetSql(page(null), ['title', 'rank', 'id; DROP'])).toThrow('invalid');
  });
});

describe('QueryRegistry', () => {
  const status = defineQuery({
    name: 'getSystemStatus',
    params: z.strictObject({}),
    kind: 'GET',
    result: z.strictObject({ ok: z.boolean() }),
    permission: AUTHENTICATED_ONLY,
    tenantBinding: 'OPTIONAL',
    handler: () => Promise.resolve({ ok: true }),
  });

  it('keeps diagnostics to the kernel and refuses duplicates and late registration', () => {
    const registry = new QueryRegistry();
    expect(() => registry.register(status)).toThrow('reserved for kernel diagnostics');
    registry.registerKernel(status).register(list());
    expect(registry.names()).toEqual(['getSystemStatus', 'listProcedures']);
    expect(() => registry.register(list())).toThrow('already registered');
    expect(() => registry.register({ ...list(), name: 'other' })).toThrow('use defineQuery()');
    registry.seal();
    expect(registry.sealed).toBe(true);
    expect(() => registry.register(list({ name: 'listRuns' }))).toThrow('sealed');
    expect(registry.get('listProcedures')?.kind).toBe('LIST');
  });
});
