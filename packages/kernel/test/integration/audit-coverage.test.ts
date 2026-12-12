import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AuditPayloadRegistry } from '../../src/audit/payload-registry.js';
import { mapPgError } from '../../src/db/pg-errors.js';
import { txClient } from '../../src/db/tx.js';
import { setFeatureFlagCommand } from '../../src/flags/set-feature-flag.js';
import { defineCommand } from '../../src/pipeline/define-command.js';
import { CommandRegistry } from '../../src/pipeline/registry.js';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';
import type { LoginRole } from '../../src/testing/postgres.js';
import { auditCoverage, uncoveredCommands } from '../../src/testing/stage-matrix.js';
import type { StageMatrixSubject } from '../../src/testing/stage-matrix.js';
import { auditRows, commandBus, envelope, userContext } from './fixtures/command-bus.js';
import {
  flagRegistry,
  ids,
  registerCases,
  setFeatureFlagSubject,
} from './fixtures/stage-matrix.js';

/**
 * T02-028 (IF-07 done): `audit_events` is append-only for every role, and a mutation attempt is
 * classified as a security invariant violation, counted in `pos_kernel_invariant_violations_total`
 * (S02-AC-018, AUD-002, INV-15); every command the kernel registers writes exactly one `COMMAND`
 * row on success and exactly one `REJECTION` row per post-authentication refusal (AUD-001,
 * AUD-004). The control plane runs the same coverage over its whole composed registry
 * (`apps/control-plane/test/integration/audit-coverage.test.ts`).
 */
let tdb: TestDatabase;
const db = () => tdb;
const tenant = ids.next('tnt');

/** One row in this month's partition and one in DEFAULT, so every target has a row to change. */
beforeAll(async () => {
  tdb = await createTestDatabase();
  for (const occurredAt of [new Date(), new Date('2099-01-15T00:00:00Z')]) {
    await tdb.postgres.sql(
      `INSERT INTO kernel.audit_events
         (id, tenant_id, occurred_at, kind, action, result, principal_type, principal_ref, surface,
          correlation_id, data_origin, event_hash)
       VALUES ($1, $2, $3, 'SYSTEM', 'kernel.test.recorded', 'SUCCEEDED', 'SYSTEM_JOB',
               'SYSTEM_JOB:test', 'WORKER', $4, 'LIVE', $5)`,
      [ids.next('aud'), tenant, occurredAt, ids.next('cor'), `sha256:${'0'.repeat(64)}`],
    );
  }
});

afterAll(async () => {
  await tdb.stop();
});

type Attempt = { readonly error: unknown; readonly rowCount: number | null };

/** Runs `statements` in one transaction as `role`, bound to the tenant, then rolls back. */
async function attempt(role: LoginRole | 'admin', statements: readonly string[]): Promise<Attempt> {
  const url = role === 'admin' ? tdb.postgres.adminUrl : tdb.postgres.url(role);
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenant]);
    let rowCount: number | null = null;
    for (const statement of statements) rowCount = (await client.query(statement)).rowCount;
    return { error: undefined, rowCount };
  } catch (error) {
    return { error, rowCount: null };
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    await client.end();
  }
}

const auditDigest = async () =>
  (
    await tdb.postgres.sql<{ rows: number; digest: string }>(
      `SELECT count(*)::int AS rows, md5(string_agg(a::text, '|' ORDER BY a.seq)) AS digest
         FROM kernel.audit_events a`,
    )
  )[0];

/** The partition holding this month's rows, e.g. `kernel.audit_events_y2026m12`. */
async function currentPartition(): Promise<string> {
  const [row] = await tdb.postgres.sql<{ name: string }>(
    `SELECT c.relname AS name FROM kernel.audit_events a
       JOIN pg_class c ON c.oid = a.tableoid
      WHERE a.tenant_id = $1 AND c.relname <> 'audit_events_default' LIMIT 1`,
    [tenant],
  );
  return `kernel.${String(row?.name)}`;
}

const MUTATIONS = {
  UPDATE: (t: string) => `UPDATE ${t} SET action = 'kernel.test.tampered'`,
  DELETE: (t: string) => `DELETE FROM ${t}`,
  TRUNCATE: (t: string) => `TRUNCATE ${t}`,
} as const;
const ROLES = ['pos_app', 'pos_kernel', 'pos_migrator', 'pos_analytics_ro', 'admin'] as const;
const SECURITY_INVARIANTS = ['pg.insufficient_privilege', 'pg.immutable_row'];

describe('append-only audit_events, role by role (S02-AC-018)', () => {
  it('refuses UPDATE, DELETE and TRUNCATE on the table and its partitions for every role', async () => {
    const before = await auditDigest();
    const targets = [
      'kernel.audit_events',
      await currentPartition(),
      'kernel.audit_events_default',
    ];
    const outcomes: string[] = [];
    for (const role of ROLES) {
      for (const [operation, sql] of Object.entries(MUTATIONS)) {
        for (const target of targets) {
          const { error, rowCount } = await attempt(role, [sql(target)]);
          const label = `${role} ${operation} ${target}`;
          if (error === undefined) {
            // Only the owner gets this far: FORCE RLS hides every row from it (no policy).
            outcomes.push(`${label}: no row visible (${String(rowCount)})`);
            continue;
          }
          const mapped = mapPgError(error);
          const sqlstate = (error as { code?: string }).code;
          outcomes.push(`${label}: ${String(sqlstate)} ${String(mapped.invariant)}`);
          // Each refusal is a security invariant: the bus counts it (onInvariant) and logs it.
          expect(mapped).toMatchObject({ code: 'INTERNAL_ERROR', security: true });
          expect(SECURITY_INVARIANTS).toContain(mapped.invariant);
        }
      }
    }
    const visibleToOwner = outcomes.filter((o) => o.includes('no row visible')).sort();
    expect(visibleToOwner).toEqual(
      ['UPDATE', 'DELETE']
        .flatMap((op) => targets.map((t) => `pos_migrator ${op} ${t}: no row visible (0)`))
        .sort(),
    );
    expect(await auditDigest()).toEqual(before);
  });

  it('stops the owner by trigger even once it lifts FORCE ROW LEVEL SECURITY (a reviewed DDL change)', async () => {
    for (const operation of ['UPDATE', 'DELETE'] as const) {
      const { error } = await attempt('pos_migrator', [
        'ALTER TABLE kernel.audit_events NO FORCE ROW LEVEL SECURITY',
        MUTATIONS[operation]('kernel.audit_events'),
      ]);
      expect(error).toMatchObject({ code: 'P0001', message: 'POS_IMMUTABLE_ROW' });
      expect(mapPgError(error)).toMatchObject({ invariant: 'pg.immutable_row', security: true });
    }
  });

  it('counts an attempt from a command handler as an invariant violation and audits the refusal', async () => {
    const tamper = defineCommand({
      name: 'tamperWithAudit',
      payload: z.strictObject({ operation: z.enum(['UPDATE', 'DELETE', 'TRUNCATE']) }),
      result: z.null(),
      permission: 'procedure.author',
      async handler(ctx, { operation }) {
        await txClient(ctx.tx).query(MUTATIONS[operation]('kernel.audit_events'));
        return { result: null, revisions: {} };
      },
    });
    const h = commandBus(tdb, new CommandRegistry().register(tamper).seal());
    const before = await auditDigest();
    for (const operation of ['UPDATE', 'DELETE', 'TRUNCATE'] as const) {
      const ctx = userContext(tenant);
      const outcome = await h.bus.dispatch(ctx, envelope('tamperWithAudit', { operation }));
      expect(outcome.ok ? 'OK' : [outcome.rejection.stage, outcome.rejection.code]).toEqual([
        'S12',
        'INTERNAL_ERROR',
      ]);
      expect((await auditRows(tdb, ctx.correlationId)).map((r) => [r.kind, r.result])).toEqual([
        ['REJECTION', 'ERROR'],
      ]);
    }
    expect(h.invariants).toEqual([
      'pg.insufficient_privilege',
      'pg.insufficient_privilege',
      'pg.insufficient_privilege',
    ]);
    // Only the three REJECTION rows were added.
    expect((await auditDigest())?.rows).toBe((before?.rows ?? 0) + 3);
  });
});

/**
 * The commands the kernel itself defines, registered as `main-api.ts` registers them (the control
 * plane's suite covers the whole composed registry). Each needs a coverage subject; a kernel
 * command registered here without one fails the first test below.
 */
const kernelRegistry = new CommandRegistry()
  .register(setFeatureFlagCommand({ flags: flagRegistry(), payloads: new AuditPayloadRegistry() }))
  .seal();
const subjects: Readonly<Record<string, StageMatrixSubject>> = {
  setFeatureFlag: setFeatureFlagSubject(db),
};

describe('registry-wide audit coverage of the kernel commands (AUD-001, AUD-004)', () => {
  it('has a coverage subject for every registered command', () => {
    expect(uncoveredCommands(kernelRegistry, Object.keys(subjects))).toEqual([]);
  });

  for (const name of kernelRegistry.names()) {
    const subject = subjects[name];
    if (subject === undefined) continue;
    describe(`command ${name}`, () => {
      registerCases(auditCoverage(subject));
    });
  }
});
