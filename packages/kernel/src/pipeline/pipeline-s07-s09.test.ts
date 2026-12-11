import type { Instant, Tx } from '@procedureos/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { KernelInvariantError } from '../errors/invariant.js';
import { FakeAuthorizationService, TEST_TENANT_ID, trustedContext } from '../testing/index.js';
import { AUTHENTICATED_ONLY, defineCommand } from './define-command.js';
import type { CommandSpec, ResolvedResource } from './define-command.js';
import { StageRejection } from './rejection.js';
import { commandTxOptions } from './stages/s07-transaction.js';
import { resolveResource } from './stages/s08-resource.js';
import { AUTHORIZE_TIMEOUT_MS, authorizeCommand } from './stages/s09-authorize.js';

const PROCEDURE = { kind: 'PROCEDURE', id: 'prc_01JF0000000000000000000010' } as const;
const TX = Object.freeze({}) as Tx;
const payload = z.strictObject({ procedureId: z.string() });

const command = (overrides: Partial<CommandSpec<typeof payload, null>> = {}) =>
  defineCommand({
    name: 'editProcedure',
    payload,
    result: z.null(),
    permission: 'procedure.author',
    handler: () => Promise.resolve({ result: null, revisions: {} }),
    ...overrides,
  });

const found = (resolved: ResolvedResource | null) =>
  command({ resource: () => Promise.resolve(resolved) });

async function rejection(promise: Promise<unknown>): Promise<StageRejection> {
  const error: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(StageRejection);
  return error as StageRejection;
}

/** What the HTTP layer sends for a rejection (error-mapper). */
const visible = (r: StageRejection) => ({
  code: r.code,
  messageKey: r.messageKey,
  fieldErrors: r.fieldErrors,
  remediation: r.remediation,
});

afterEach(() => {
  vi.useRealTimers();
});

describe('S7 transaction options', () => {
  it('uses the definition isolation and timeout', () => {
    expect(commandTxOptions(command())).toEqual({ isolation: 'READ_COMMITTED', timeoutMs: 5_000 });
    expect(commandTxOptions(command({ isolation: 'SERIALIZABLE', timeoutMs: 9_000 }))).toEqual({
      isolation: 'SERIALIZABLE',
      timeoutMs: 9_000,
    });
  });
});

describe('S8 resource', () => {
  const ctx = trustedContext();

  it('defaults to the tenant and passes the hook its inputs', async () => {
    expect(await resolveResource(command(), TX, { procedureId: 'x' }, ctx)).toEqual({
      ref: { kind: 'TENANT', id: TEST_TENANT_ID },
    });
    const hook = vi.fn(() => Promise.resolve({ ref: PROCEDURE }));
    const definition = command({ resource: hook });
    expect(await resolveResource(definition, TX, { procedureId: 'x' }, ctx)).toEqual({
      ref: PROCEDURE,
    });
    expect(hook).toHaveBeenCalledWith(TX, { procedureId: 'x' }, ctx);
  });

  it('rejects a missing target with NOT_FOUND', async () => {
    const r = await rejection(resolveResource(found(null), TX, {}, ctx));
    expect([r.stage, r.code, r.reason]).toEqual(['S8', 'NOT_FOUND', 'RESOURCE_NOT_FOUND']);
  });

  it('treats a malformed ref as a defect', async () => {
    const bad = found({ ref: { kind: 'PROCEDURE', id: '' } });
    await expect(resolveResource(bad, TX, {}, ctx)).rejects.toBeInstanceOf(KernelInvariantError);
  });
});

describe('S9 authorization', () => {
  const ctx = trustedContext();
  const resource: ResolvedResource = {
    ref: PROCEDURE,
    facts: {
      kind: 'PROCEDURE',
      procedureId: PROCEDURE.id,
      ownerAccountIds: ['account-0001'],
      loadedAt: '2026-12-10T12:00:00.000Z' as Instant,
      loadedBy: 'S06',
    },
  };

  it('skips AUTHENTICATED_ONLY commands and returns allowing decisions', async () => {
    const authz = new FakeAuthorizationService().allow('procedure.author');
    const open = command({ permission: AUTHENTICATED_ONLY });
    expect(await authorizeCommand({ tx: TX, definition: open, ctx, resource, authz })).toBeNull();
    const decision = await authorizeCommand({
      tx: TX,
      definition: command(),
      ctx,
      resource,
      authz,
    });
    expect(decision?.allowed).toBe(true);
    expect(authz.calls).toEqual([
      {
        ctx,
        action: 'procedure.author',
        resource: PROCEDURE,
        facts: resource.facts,
        inTx: true,
        controlled: false,
      },
    ]);
  });

  it('maps denials to their code and keeps the authz summary', async () => {
    const authz = new FakeAuthorizationService().deny('procedure.publish', {
      code: 'SOD_VIOLATION',
      reasons: ['SOD_AUTHOR_SELF_PUBLISH'],
    });
    const forbidden = await rejection(
      authorizeCommand({ tx: TX, definition: command(), ctx, resource, authz }),
    );
    expect([forbidden.stage, forbidden.code, forbidden.reason]).toEqual([
      'S9',
      'FORBIDDEN',
      'DENIED',
    ]);
    expect(forbidden.authz).toEqual({
      policyVersionId: FakeAuthorizationService.POLICY_VERSION_ID,
      evaluatedPrincipal: 'user:account-0001',
      reasons: ['NO_GRANT'],
    });
    const sod = await rejection(
      authorizeCommand({
        tx: TX,
        definition: command({ permission: 'procedure.publish' }),
        ctx,
        resource,
        authz,
      }),
    );
    expect([sod.code, sod.authz?.reasons]).toEqual(['SOD_VIOLATION', ['SOD_AUTHOR_SELF_PUBLISH']]);
  });

  it('conceals the resource when the read permission is denied too (IAM-009)', async () => {
    const definition = command({ readPermission: 'procedure.read' });
    const concealed = await rejection(
      authorizeCommand({
        tx: TX,
        definition,
        ctx,
        resource,
        authz: new FakeAuthorizationService(),
      }),
    );
    expect([concealed.stage, concealed.code, concealed.reason]).toEqual([
      'S9',
      'NOT_FOUND',
      'CONCEALED',
    ]);
    expect(concealed.authz?.reasons).toEqual(['NO_GRANT']);
    const missing = await rejection(resolveResource(found(null), TX, {}, ctx));
    expect(visible(concealed)).toEqual(visible(missing));

    const readable = new FakeAuthorizationService().allow('procedure.read');
    const denied = await rejection(
      authorizeCommand({ tx: TX, definition, ctx, resource, authz: readable }),
    );
    expect(denied.code).toBe('FORBIDDEN');
    expect(readable.calls.map((c) => c.action)).toEqual(['procedure.author', 'procedure.read']);
  });

  it('flags the check of a controlled command, never its read check (S03-DR-034)', async () => {
    const authz = new FakeAuthorizationService();
    const suspend = command({ controlled: true, readPermission: 'procedure.read' });
    await rejection(authorizeCommand({ tx: TX, definition: suspend, ctx, resource, authz }));
    expect(authz.calls.map((c) => [c.action, c.controlled, c.inTx])).toEqual([
      ['procedure.author', true, true],
      ['procedure.read', false, true],
    ]);
  });

  it('fails closed when the service throws', async () => {
    const authz = new FakeAuthorizationService().fail(new Error('policy store down'));
    const r = await rejection(
      authorizeCommand({ tx: TX, definition: command(), ctx, resource, authz }),
    );
    expect([r.stage, r.code, r.reason]).toEqual(['S9', 'DEPENDENCY_UNAVAILABLE', 'AUTHZ_FAILED']);
    expect(r.cause).toEqual(new Error('policy store down'));
  });

  it('fails closed after the 2 s budget', async () => {
    vi.useFakeTimers();
    const authz = new FakeAuthorizationService().allow('procedure.author').delay(60_000);
    const pending = rejection(
      authorizeCommand({ tx: TX, definition: command(), ctx, resource, authz }),
    );
    await vi.advanceTimersByTimeAsync(AUTHORIZE_TIMEOUT_MS);
    const r = await pending;
    expect([r.code, r.reason]).toEqual(['DEPENDENCY_UNAVAILABLE', 'AUTHZ_TIMEOUT']);
    expect(AUTHORIZE_TIMEOUT_MS).toBe(2_000);

    const quick = new FakeAuthorizationService().allow('procedure.author').delay(100);
    const late = rejection(
      authorizeCommand({
        tx: TX,
        definition: command(),
        ctx,
        resource,
        authz: quick,
        timeoutMs: 50,
      }),
    );
    await vi.advanceTimersByTimeAsync(50);
    expect((await late).reason).toBe('AUTHZ_TIMEOUT');
  });
});
