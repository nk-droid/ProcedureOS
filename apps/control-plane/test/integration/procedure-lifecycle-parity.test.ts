import type { TenantId } from '@procedureos/contracts';
import { createTestDatabase } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { VERSION_STATES, canTransition } from '../../src/modules/procedure/domain/lifecycle.js';
import type { VersionState } from '../../src/modules/procedure/domain/lifecycle.js';
import {
  approveSql,
  asTenant,
  draftRow,
  insert,
  lit,
  migrationsThrough,
  procedureRow,
  provisionTenant,
  publishSql,
  versionRow,
} from './support/procedure-db.js';

/**
 * T09-011: the domain transition table and the database trigger agree on all 49 ordered pairs
 * (procedure/lifecycleParity). A pair the trigger refuses raises P0901; any other outcome counts
 * as accepted. On the diagonal the trigger sees no transition (an UPDATE that leaves `state`
 * alone, such as a revision bump, must pass), while the domain refuses a move to the same state:
 * the seven pairs assert that intended difference instead of equality.
 */
let tdb: TestDatabase;
let tenant: TenantId;

const set = (id: string, state: VersionState) =>
  `UPDATE public.procedure_versions SET state = ${lit(state)} WHERE id = ${lit(id)}`;

/** Walks a fresh IN_REVIEW version to `target` through allowed transitions only. */
async function versionIn(target: VersionState): Promise<string> {
  const procedure = procedureRow(tenant);
  const draft = draftRow(tenant, procedure.id, { status: 'LOCKED_IN_REVIEW' });
  const version = versionRow(tenant, procedure.id, draft.id);
  await insert(tdb.postgres, 'procedures', procedure);
  await insert(tdb.postgres, 'procedure_drafts', draft);
  await insert(tdb.postgres, 'procedure_versions', version);
  const run = (text: string) => asTenant(tdb, tenant, text);
  const path: Record<VersionState, readonly string[]> = {
    IN_REVIEW: [],
    DRAFT: [set(version.id, 'DRAFT')],
    APPROVED: [approveSql(version.id)],
    PUBLISHED: [approveSql(version.id), publishSql(version.id)],
    SUSPENDED: [approveSql(version.id), publishSql(version.id), set(version.id, 'SUSPENDED')],
    SUPERSEDED: [approveSql(version.id), publishSql(version.id), set(version.id, 'SUPERSEDED')],
    RETIRED: [approveSql(version.id), publishSql(version.id), set(version.id, 'RETIRED')],
  };
  for (const text of path[target]) await run(text);
  return version.id;
}

async function dbAllows(from: VersionState, to: VersionState): Promise<boolean> {
  const id = await versionIn(from);
  // Moving to PUBLISHED from APPROVED is the one transition that sets the publication record.
  const text = from === 'APPROVED' && to === 'PUBLISHED' ? publishSql(id) : set(id, to);
  try {
    await asTenant(tdb, tenant, text);
    return true;
  } catch (error) {
    if ((error as { code?: string }).code === 'P0901') return false;
    throw error;
  }
}

beforeAll(async () => {
  tdb = await createTestDatabase({ migrationsDir: migrationsThrough() });
  tenant = await provisionTenant(tdb.postgres, 'cloud-a');
}, 120_000);

afterAll(async () => {
  await tdb.stop();
});

describe('lifecycle parity (procedure/lifecycleParity)', () => {
  const pairs = VERSION_STATES.flatMap((from) => VERSION_STATES.map((to) => [from, to] as const));
  it('covers 49 ordered pairs', () => {
    expect(pairs).toHaveLength(49);
  });
  it.each(pairs)('%s -> %s agrees with the trigger', async (from, to) => {
    // The diagonal: the trigger sees no transition, the domain refuses a move to the same state.
    const expected = from === to ? true : canTransition(from, to);
    expect(await dbAllows(from, to)).toBe(expected);
  });
});
