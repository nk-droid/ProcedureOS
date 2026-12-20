import type { Tx } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { trustedContext } from '@procedureos/kernel/testing';
import { noHolds, procedureAuthorization } from './procedure.js';
import type { ComposedAuthorization } from './iam.js';

const authz = procedureAuthorization({
  roleMappings: {
    resolveRoleMapping: () =>
      Promise.resolve({
        users: [
          { accountId: 'a-1', active: true },
          { accountId: 'a-2', active: false },
        ],
      }),
  } as unknown as ComposedAuthorization['roleMappings'],
});
const ctx = trustedContext();
const subject = (over: Record<string, unknown> = {}) => ({
  permission: 'procedure.publish',
  versionId: 'ver_1',
  draftAuthorAccountIds: ['author'],
  ...over,
});

/** The caller's open transaction; nothing here reads through it. */
const tx = {} as Tx;

describe('procedureAuthorization (IF-09 for S09)', () => {
  it('denies an author publishing without an independent approval', async () => {
    const out = await authz.evaluateSod(ctx, {
      rule: 'AUTHOR_SELF_PUBLISH',
      actor: 'author',
      subject: subject(),
    });
    expect(out).toMatchObject({ allowed: false, reasonKey: 'AUTHOR_SELF_PUBLISH' });
  });

  it('allows a publisher who did not author, and an author with an independent approval', async () => {
    const other = await authz.evaluateSod(ctx, { rule: 'X', actor: 'pub', subject: subject() });
    expect(other.allowed).toBe(true);
    const approved = await authz.evaluateSod(ctx, {
      rule: 'X',
      actor: 'author',
      subject: subject({ reviews: [{ reviewerAccountId: 'r', outcome: 'APPROVE' }] }),
    });
    expect(approved.allowed).toBe(true);
  });

  it('answers role-mapping membership from the active users only', async () => {
    const at = '2026-12-16T00:00:00.000Z' as never;
    expect(await authz.hasRoleMapping(ctx, 'a-1', 'qa', at, tx)).toBe(true);
    expect(await authz.hasRoleMapping(ctx, 'a-2', 'qa', at, tx)).toBe(false);
  });

  it('holds nothing', async () => {
    expect(
      await noHolds.activeHolds({} as never, { kind: 'PROCEDURE', id: 'p' }, 'START', '' as never),
    ).toEqual([]);
  });
});
