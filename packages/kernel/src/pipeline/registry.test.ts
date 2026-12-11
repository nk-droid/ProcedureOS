import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AUTHENTICATED_ONLY, CommandDefinitionError, defineCommand } from './define-command.js';
import type { CommandPermission } from './define-command.js';
import { CommandRegistry } from './registry.js';

const command = (name: string, permission: CommandPermission = 'tenant.admin') =>
  defineCommand({
    name,
    payload: z.strictObject({ value: z.number() }),
    result: z.strictObject({ value: z.number() }),
    permission,
    handler: (_ctx, payload) => Promise.resolve({ result: payload, revisions: {} }),
  });

describe('CommandRegistry (S02-DR-028)', () => {
  it('routes by name and describes commands in name order', () => {
    const registry = new CommandRegistry()
      .register(command('zetaCommand'))
      .registerKernel(command('alphaCommand', AUTHENTICATED_ONLY))
      .seal();
    expect(registry.get('zetaCommand')?.name).toBe('zetaCommand');
    expect(registry.get('missing')).toBeUndefined();
    expect(registry.names()).toEqual(['alphaCommand', 'zetaCommand']);

    const [alpha, zeta] = registry.describe();
    expect(alpha).toMatchObject({ name: 'alphaCommand', permission: 'AUTHENTICATED_ONLY' });
    expect(zeta).toMatchObject({
      name: 'zetaCommand',
      permission: 'tenant.admin',
      allowedPrincipals: ['USER'],
      controlled: false,
      idempotencyRetention: 'P7D',
    });
    expect(zeta?.payload.shape).toHaveProperty('value');
    expect(Object.isFrozen(registry.describe())).toBe(true);
  });

  it('reserves AUTHENTICATED_ONLY for kernel registrations', () => {
    expect(() => new CommandRegistry().register(command('probe', AUTHENTICATED_ONLY))).toThrow(
      'AUTHENTICATED_ONLY is reserved for kernel diagnostics',
    );
  });

  it('rejects duplicates, registration after sealing and undeclared definitions', () => {
    const registry = new CommandRegistry().register(command('once'));
    expect(() => registry.register(command('once'))).toThrow(CommandDefinitionError);
    const forged = { ...command('forged') };
    expect(() => registry.register(forged)).toThrow('use defineCommand()');
    registry.seal();
    expect(registry.sealed).toBe(true);
    expect(() => registry.registerKernel(command('late'))).toThrow('the registry is sealed');
  });
});
