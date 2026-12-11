import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  AUTHENTICATED_ONLY,
  CommandDefinitionError,
  defineCommand,
  isAuthenticatedOnly,
} from './define-command.js';
import type { CommandSpec } from './define-command.js';

const payload = z.strictObject({ title: z.string().min(1), accountId: z.string().optional() });
const result = z.strictObject({ id: z.string() });

const spec = {
  name: 'renameProcedure',
  payload,
  result,
  permission: 'procedure.author',
  handler: () => Promise.resolve({ result: { id: 'x' }, revisions: {} }),
} satisfies CommandSpec<typeof payload, { id: string }>;

function invalid(overrides: Record<string, unknown>): string {
  try {
    defineCommand({ ...spec, ...overrides });
  } catch (error) {
    if (error instanceof CommandDefinitionError) return error.message;
    throw error;
  }
  throw new Error('expected a CommandDefinitionError');
}

describe('defineCommand (S02-DR-028)', () => {
  it('applies the defaults and freezes the definition', () => {
    const def = defineCommand(spec);
    expect(def).toMatchObject({
      name: 'renameProcedure',
      permission: 'procedure.author',
      readPermission: undefined,
      allowedPrincipals: ['USER'],
      allowedSurfaces: undefined,
      controlled: false,
      requireExpected: false,
      isolation: 'READ_COMMITTED',
      timeoutMs: 5000,
      maxBodyBytes: undefined,
      flag: undefined,
      identityFieldAllowList: [],
      idempotencyRetention: 'P7D',
      auditPayload: undefined,
    });
    expect(Object.isFrozen(def)).toBe(true);
    expect(Object.isFrozen(def.allowedPrincipals)).toBe(true);
  });

  it('keeps every declared option', () => {
    const def = defineCommand({
      ...spec,
      readPermission: 'procedure.read',
      allowedPrincipals: ['USER', 'AGENT_ON_BEHALF_OF_USER'],
      allowedSurfaces: ['UI_GLOBAL_PAGE', 'ROVO_ACTION'],
      requireExpected: true,
      isolation: 'SERIALIZABLE',
      timeoutMs: 30_000,
      maxBodyBytes: 2 * 1024 * 1024,
      flag: 'pos.designer.renames',
      identityFieldAllowList: ['accountId'],
      idempotencyRetention: 'PERMANENT',
      auditPayload: z.strictObject({ title: z.string() }),
    });
    expect(def.allowedSurfaces).toEqual(['UI_GLOBAL_PAGE', 'ROVO_ACTION']);
    expect(def.identityFieldAllowList).toEqual(['accountId']);
    expect(def.flag).toBe('pos.designer.renames');
  });

  it('accepts AUTHENTICATED_ONLY in either spelling', () => {
    const def = defineCommand({ ...spec, permission: { authorization: 'AUTHENTICATED_ONLY' } });
    expect(def.permission).toBe(AUTHENTICATED_ONLY);
    expect(isAuthenticatedOnly(def.permission)).toBe(true);
  });

  it('forces controlled commands to USER principals with a permission', () => {
    expect(defineCommand({ ...spec, controlled: true }).allowedPrincipals).toEqual(['USER']);
    const publish = defineCommand({ ...spec, permission: 'procedure.publish' });
    expect([publish.controlled, publish.allowedPrincipals]).toEqual([true, ['USER']]);
    expect(
      invalid({ permission: 'approval.decide', allowedPrincipals: ['USER', 'APP'] }),
    ).toContain('controlled command allows only USER');
    expect(invalid({ controlled: true, allowedPrincipals: ['USER', 'APP'] })).toContain(
      'controlled command allows only USER',
    );
    expect(invalid({ controlled: true, permission: AUTHENTICATED_ONLY })).toContain(
      'controlled command needs a permission',
    );
  });

  it.each([
    [{ name: 'RenameProcedure' }, 'lowerCamel'],
    [{ name: 'x' }, 'lowerCamel'],
    [{ payload: z.object({ title: z.string() }) }, 'strict object'],
    [{ payload: z.looseObject({ title: z.string() }) }, 'strict object'],
    [{ payload: z.string() }, 'strict object'],
    [{ result: { parse: () => null } }, 'Zod schema'],
    [{ handler: 'nope' }, 'handler'],
    [{ permission: 'Procedure.Publish' }, 'permission'],
    [{ permission: 'procedure' }, 'permission'],
    [{ permission: { authorization: 'AUTHENTICATED_ONLY', extra: 1 } }, 'permission'],
    [{ permission: 'procedure.delete' }, 'permission'],
    [{ readPermission: 'read' }, 'readPermission'],
    [{ resource: 'procedure' }, 'resource'],
    [{ allowedPrincipals: [] }, 'must not be empty'],
    [{ allowedPrincipals: ['USER', 'USER'] }, 'duplicates'],
    [{ allowedPrincipals: ['ROBOT'] }, 'unknown values ROBOT'],
    [{ allowedSurfaces: ['UI_NOWHERE'] }, 'unknown values UI_NOWHERE'],
    [{ allowedSurfaces: [] }, 'must not be empty'],
    [{ timeoutMs: 30_001 }, 'timeoutMs'],
    [{ timeoutMs: 0 }, 'timeoutMs'],
    [{ timeoutMs: 1.5 }, 'timeoutMs'],
    [{ maxBodyBytes: 2 * 1024 * 1024 + 1 }, 'maxBodyBytes'],
    [{ maxBodyBytes: 1023 }, 'maxBodyBytes'],
    [{ flag: 'designer.renames' }, 'flag'],
    [{ isolation: 'REPEATABLE_READ' }, 'isolation'],
    [{ idempotencyRetention: 'P30D' }, 'idempotencyRetention'],
    [{ identityFieldAllowList: ['title'] }, 'unknown field title'],
    [{ identityFieldAllowList: ['tenantId'] }, 'tenantId is not in payload'],
    [{ auditPayload: {} }, 'auditPayload'],
  ])('rejects %j', (overrides, message) => {
    expect(invalid(overrides)).toContain(message);
  });

  it('names the command in the error', () => {
    expect(invalid({ timeoutMs: 0 })).toMatch(/^command renameProcedure: /);
  });
});
