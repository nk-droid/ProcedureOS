import { SHA256_PATTERN } from '@procedureos/contracts';
import type { PrincipalType, Surface, TrustedContext } from '@procedureos/contracts';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { FakeFlagReader, TEST_TENANT_ID, trustedContext } from '../testing/index.js';
import { defineCommand } from './define-command.js';
import type { CommandSpec } from './define-command.js';
import { runPreflight } from './preflight.js';
import { StageRejection } from './rejection.js';
import { CommandRegistry } from './registry.js';

const CANARY = 'canary-value-7f3a';
const PROCEDURE = 'prc_01JF0000000000000000000010';

const payload = z.strictObject({
  title: z.string().min(1).max(20),
  steps: z.array(z.strictObject({ name: z.string() })).max(3),
  mode: z.enum(['DRAFT', 'FINAL']),
  assignee: z.strictObject({ accountId: z.string() }).optional(),
  accountId: z.string().optional(),
});

function command(name: string, overrides: Partial<CommandSpec<typeof payload, null>> = {}) {
  const handler = vi.fn(() => Promise.resolve({ result: null, revisions: {} }));
  const definition = defineCommand({
    name,
    payload,
    result: z.null(),
    permission: 'procedure.author',
    handler,
    ...overrides,
  });
  return { definition, handler };
}

const plain = command('saveDraft');
const allowListed = command('assignDraft', { identityFieldAllowList: ['accountId'] });
const strictExpected = command('publishDraft', { requireExpected: true });
const controlled = command('approveDraft', {
  controlled: true,
  allowedSurfaces: ['UI_GLOBAL_PAGE'],
});
const agentFriendly = command('commentDraft', {
  allowedPrincipals: ['USER', 'AGENT_ON_BEHALF_OF_USER'],
  allowedSurfaces: ['UI_GLOBAL_PAGE', 'ROVO_ACTION'],
});
const flagged = command('summarizeDraft', { flag: 'pos.designer.summaries' });

const registry = new CommandRegistry();
for (const c of [plain, allowListed, strictExpected, controlled, agentFriendly, flagged]) {
  registry.register(c.definition);
}
registry.seal();

const handlers = [plain, allowListed, strictExpected, controlled, agentFriendly, flagged].map(
  (c) => c.handler,
);

function envelope(name: string, overrides: Record<string, unknown> = {}) {
  return {
    command: name,
    schemaVersion: '1',
    commandId: '01JF0000000000000000000003',
    idempotencyKey: 'draft-save-0001',
    payload: { title: 'Line clearance', steps: [{ name: 'Inspect' }], mode: 'DRAFT' },
    ...overrides,
  };
}

async function preflight(
  routeName: string,
  body: unknown,
  ctx: TrustedContext = trustedContext(),
  flags = new FakeFlagReader(),
) {
  return runPreflight({ registry, routeName, body, ctx, flags });
}

async function rejection(promise: Promise<unknown>): Promise<StageRejection> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof StageRejection) return error;
    throw error;
  }
  throw new Error('expected a StageRejection');
}

const paths = (r: StageRejection) => r.fieldErrors.map((e) => `${e.path}:${e.code}`);

const principals: Record<PrincipalType, TrustedContext['principal']> = {
  USER: { type: 'USER', accountId: 'account-0001' },
  AGENT_ON_BEHALF_OF_USER: {
    type: 'AGENT_ON_BEHALF_OF_USER',
    accountId: 'account-0001',
    agent: 'ROVO',
    toolKey: 'pos-comment',
  },
  APP: { type: 'APP', reason: 'PRODUCT_TRIGGER' },
  SYSTEM_JOB: { type: 'SYSTEM_JOB', jobKey: 'job-1' },
};
const as = (type: PrincipalType, surface: Surface = 'UI_GLOBAL_PAGE') =>
  trustedContext({ principal: principals[type], surface });

describe('pipeline stages S3–S6 (S02-DR-012–016)', () => {
  describe('S3 envelope', () => {
    it('returns the parsed envelope, payload, request hash and an empty flag snapshot', async () => {
      const result = await preflight('saveDraft', envelope('saveDraft'));
      expect(result.definition.name).toBe('saveDraft');
      expect(result.payload).toEqual({
        title: 'Line clearance',
        steps: [{ name: 'Inspect' }],
        mode: 'DRAFT',
      });
      expect(result.requestHash).toMatch(SHA256_PATTERN);
      expect(result.stripped).toEqual([]);
      expect(() => result.flags.isEnabled('pos.designer.summaries')).toThrow(RangeError);
    });

    it('answers NOT_FOUND for an unknown command, without request details', async () => {
      const r = await rejection(preflight('deleteEverything', envelope('deleteEverything')));
      expect([r.stage, r.code, r.reason, r.request]).toEqual([
        'S3',
        'NOT_FOUND',
        'UNKNOWN_COMMAND',
        undefined,
      ]);
    });

    it.each([
      ['a body that is not an object', [], [':INVALID_TYPE']],
      ['a missing idempotency key', { idempotencyKey: undefined }, ['idempotencyKey:REQUIRED']],
      ['a short idempotency key', { idempotencyKey: 'short' }, ['idempotencyKey:INVALID_FORMAT']],
      [
        'a malformed command ID',
        { commandId: 'not-a-ulid' },
        ['commandId:TOO_SMALL', 'commandId:INVALID_FORMAT'],
      ],
      ['schema version 2', { schemaVersion: '2' }, ['schemaVersion:INVALID_ENUM']],
      ['an unknown top-level key', { extra: 1 }, ['extra:UNRECOGNIZED_KEY']],
      ['a payload that is not an object', { payload: [] }, ['payload:INVALID_TYPE']],
    ])('rejects %s', async (_label, patch, expected) => {
      const body = Array.isArray(patch) ? patch : envelope('saveDraft', patch);
      const r = await rejection(preflight('saveDraft', body));
      expect([r.stage, r.code]).toEqual(['S3', 'VALIDATION_FAILED']);
      expect(paths(r)).toEqual(expected);
      expect(r.request).toBeUndefined();
    });

    it('rejects an envelope that names another command than the route', async () => {
      const r = await rejection(preflight('saveDraft', envelope('assignDraft')));
      expect([r.stage, ...paths(r)]).toEqual(['S3', 'command:COMMAND_MISMATCH']);
    });

    it('rejects more than 16 expected revisions and duplicate (aggregate, id) pairs', async () => {
      const entry = (i: number) => ({
        aggregate: 'procedure',
        id: `prc_01JF00000000000000000000${String(i).padStart(2, '0')}`,
        revision: 1,
      });
      const many = Array.from({ length: 17 }, (_, i) => entry(i));
      const tooMany = await rejection(
        preflight('saveDraft', envelope('saveDraft', { expected: many })),
      );
      expect(paths(tooMany)).toEqual(['expected:TOO_BIG']);
      const duplicate = await rejection(
        preflight('saveDraft', envelope('saveDraft', { expected: [entry(1), entry(1)] })),
      );
      expect([duplicate.code, ...paths(duplicate)]).toEqual([
        'VALIDATION_FAILED',
        'expected:INVALID_FORMAT',
      ]);
    });

    it('requires expected revisions when the command declares requireExpected', async () => {
      const missing = await rejection(preflight('publishDraft', envelope('publishDraft')));
      expect(paths(missing)).toEqual(['expected:REQUIRED']);
      const empty = await rejection(
        preflight('publishDraft', envelope('publishDraft', { expected: [] })),
      );
      expect(paths(empty)).toEqual(['expected:REQUIRED']);
      const ok = await preflight(
        'publishDraft',
        envelope('publishDraft', {
          expected: [{ aggregate: 'procedure', id: PROCEDURE, revision: 2 }],
        }),
      );
      expect(ok.envelope.expected).toHaveLength(1);
    });

    it('strips identity fields before validation; the request hash ignores them', async () => {
      const base = await preflight('saveDraft', envelope('saveDraft'));
      const spoofed = await preflight(
        'saveDraft',
        envelope('saveDraft', {
          tenantId: 'tnt_01JF0000000000000000000099',
          principal: { type: 'APP' },
          payload: { ...envelope('saveDraft').payload, accountId: 'victim', roles: ['admin'] },
        }),
      );
      expect(spoofed.stripped).toEqual([
        'tenantId',
        'principal',
        'payload.accountId',
        'payload.roles',
      ]);
      expect(spoofed.payload).not.toHaveProperty('accountId');
      expect(spoofed.requestHash).toBe(base.requestHash);
    });

    it('keeps allow-listed identity fields in the payload', async () => {
      const result = await preflight(
        'assignDraft',
        envelope('assignDraft', {
          payload: { ...envelope('assignDraft').payload, accountId: 'assignee-1', tenantId: 'x' },
        }),
      );
      expect(result.payload).toHaveProperty('accountId', 'assignee-1');
      expect(result.stripped).toEqual(['payload.tenantId']);
    });
  });

  describe('S4 payload validation', () => {
    it('reports every invalid field from the envelope root without echoing values', async () => {
      const body = envelope('saveDraft', {
        payload: {
          title: CANARY.repeat(3),
          steps: [{ name: CANARY }, { name: 7 }],
          mode: CANARY,
          [CANARY]: CANARY,
        },
      });
      const r = await rejection(preflight('saveDraft', body));
      expect([r.stage, r.code]).toEqual(['S4', 'VALIDATION_FAILED']);
      expect(paths(r)).toEqual([
        'payload.title:TOO_BIG',
        'payload.steps[1].name:INVALID_TYPE',
        'payload.mode:INVALID_ENUM',
        `payload.${CANARY}:UNRECOGNIZED_KEY`,
      ]);
      const messages = JSON.stringify(r.fieldErrors.map((e) => e.message));
      expect(messages).not.toContain(CANARY);
      expect(handlers.every((h) => h.mock.calls.length === 0)).toBe(true);
    });

    it('reports missing fields as REQUIRED and caps the list at 50', async () => {
      const missing = await rejection(
        preflight('saveDraft', envelope('saveDraft', { payload: {} })),
      );
      expect(paths(missing)).toEqual([
        'payload.title:REQUIRED',
        'payload.steps:REQUIRED',
        'payload.mode:REQUIRED',
      ]);
      const noise = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`k${String(i)}`, i]));
      const many = await rejection(
        preflight('saveDraft', envelope('saveDraft', { payload: noise })),
      );
      expect(many.fieldErrors).toHaveLength(50);
    });

    it('ties rejections after S3 to the parsed request', async () => {
      const r = await rejection(
        preflight('saveDraft', envelope('saveDraft', { payload: { title: '' } })),
      );
      expect(r.request?.command).toBe('saveDraft');
      expect(r.request?.requestHash).toMatch(SHA256_PATTERN);
      expect(r.request?.expected).toEqual([]);
    });
  });

  describe('S5 principal policy', () => {
    it.each(['AGENT_ON_BEHALF_OF_USER', 'APP', 'SYSTEM_JOB'] as const)(
      'refuses a controlled command from %s before authorization (S02-AC-008)',
      async (type) => {
        const flags = new FakeFlagReader();
        const r = await rejection(
          preflight('approveDraft', envelope('approveDraft'), as(type), flags),
        );
        expect([r.stage, r.code, r.reason]).toEqual([
          'S5',
          'FORBIDDEN',
          'CONTROLLED_REQUIRES_USER',
        ]);
        expect(r.request?.command).toBe('approveDraft');
        expect(flags.calls).toEqual([]);
        expect(controlled.handler).not.toHaveBeenCalled();
      },
    );

    it('allows a USER to make the controlled decision', async () => {
      await expect(preflight('approveDraft', envelope('approveDraft'))).resolves.toBeDefined();
    });

    it('refuses principals and surfaces the command does not allow', async () => {
      const app = await rejection(preflight('saveDraft', envelope('saveDraft'), as('APP')));
      expect([app.stage, app.reason]).toEqual(['S5', 'PRINCIPAL_NOT_ALLOWED']);
      const surface = await rejection(
        preflight('approveDraft', envelope('approveDraft'), as('USER', 'UI_ISSUE_PANEL')),
      );
      expect([surface.stage, surface.reason]).toEqual(['S5', 'SURFACE_NOT_ALLOWED']);
      await expect(
        preflight(
          'commentDraft',
          envelope('commentDraft'),
          as('AGENT_ON_BEHALF_OF_USER', 'ROVO_ACTION'),
        ),
      ).resolves.toBeDefined();
    });

    it('validates the payload before applying principal policy', async () => {
      const r = await rejection(
        preflight('approveDraft', envelope('approveDraft', { payload: {} }), as('APP')),
      );
      expect([r.stage, r.code]).toEqual(['S4', 'VALIDATION_FAILED']);
    });
  });

  describe('S6 flag gate', () => {
    it('refuses a command whose flag is off for the tenant (S02-DR-016)', async () => {
      const flags = new FakeFlagReader()
        .set('pos.designer.summaries', true)
        .set('pos.designer.summaries', false, TEST_TENANT_ID);
      const r = await rejection(
        preflight('summarizeDraft', envelope('summarizeDraft'), trustedContext(), flags),
      );
      expect([r.stage, r.code, r.messageKey]).toEqual([
        'S6',
        'PRECONDITION_FAILED',
        'pos.error.featureDisabled',
      ]);
      expect(r.remediation).toEqual({
        kind: 'CONTACT_ROLE',
        messageKey: 'pos.remediation.contactRole',
        roleKey: 'tenant.admin',
      });
      expect(flags.calls).toEqual([{ tenantId: TEST_TENANT_ID, keys: ['pos.designer.summaries'] }]);
    });

    it('returns the snapshot when the flag is on', async () => {
      const flags = new FakeFlagReader().set('pos.designer.summaries', true);
      const result = await preflight(
        'summarizeDraft',
        envelope('summarizeDraft'),
        trustedContext(),
        flags,
      );
      expect(result.flags.isEnabled('pos.designer.summaries')).toBe(true);
    });

    it('does not read flags for commands without one', async () => {
      const flags = new FakeFlagReader();
      await preflight('saveDraft', envelope('saveDraft'), trustedContext(), flags);
      expect(flags.calls).toEqual([]);
    });

    it('lets a flag reader failure through unchanged', async () => {
      const outage = new Error('flags unavailable');
      const flags = new FakeFlagReader().fail(outage);
      await expect(
        preflight('summarizeDraft', envelope('summarizeDraft'), trustedContext(), flags),
      ).rejects.toBe(outage);
    });
  });
});
