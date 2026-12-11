import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readBootstrapRolesSql, startTestPostgres } from '../../src/testing/postgres.js';
import type { TestPostgres } from '../../src/testing/postgres.js';

/** T02-007: role bootstrap (S02-DR-055, design §3.8). */
let db: TestPostgres;

beforeAll(async () => {
  db = await startTestPostgres();
});

afterAll(async () => {
  await db.stop();
});

describe('bootstrap-roles.sql', () => {
  it('runs again without error', async () => {
    await expect(db.sql(readBootstrapRolesSql())).resolves.toBeDefined();
  });

  it('creates every role without superuser or RLS bypass', async () => {
    const rows = await db.sql<{ rolname: string; rolcanlogin: boolean }>(
      `SELECT rolname, rolcanlogin FROM pg_roles
        WHERE rolname LIKE 'pos\\_%' AND NOT rolsuper AND NOT rolbypassrls ORDER BY rolname`,
    );
    expect(rows).toEqual([
      { rolname: 'pos_analytics_ro', rolcanlogin: true },
      { rolname: 'pos_app', rolcanlogin: true },
      { rolname: 'pos_kernel', rolcanlogin: true },
      { rolname: 'pos_migrator', rolcanlogin: true },
      { rolname: 'pos_qa_readonly', rolcanlogin: true },
      { rolname: 'pos_retention', rolcanlogin: false },
      { rolname: 'pos_tenant_resolver', rolcanlogin: false },
    ]);
  });

  it('applies role-level session settings', async () => {
    const [app] = await db.sql<{ idle: string; path: string }>(
      `SELECT current_setting('idle_in_transaction_session_timeout') AS idle,
              current_setting('search_path') AS path`,
      [],
      'pos_app',
    );
    expect(app).toEqual({ idle: '1min', path: 'public, kernel' });
  });

  it('lets the migrator act as pos_kernel without inheriting its privileges', async () => {
    const [grant] = await db.sql<{ inherit: boolean; set: boolean }>(
      `SELECT inherit_option AS inherit, set_option AS set FROM pg_auth_members
        WHERE roleid = 'pos_kernel'::regrole AND member = 'pos_migrator'::regrole`,
    );
    expect(grant).toEqual({ inherit: false, set: true });
    const [who] = await db.sql<{ user: string }>(
      'SET ROLE pos_kernel; SELECT current_user AS user',
      [],
      'pos_migrator',
    );
    expect(who).toEqual({ user: 'pos_kernel' });
    await expect(db.sql('SET ROLE pos_migrator', [], 'pos_kernel')).rejects.toThrow(
      /permission denied/,
    );
  });

  it('lets only the migrator create objects', async () => {
    await expect(db.sql('CREATE TABLE public.app_probe (id int)', [], 'pos_app')).rejects.toThrow(
      /permission denied/,
    );
    await expect(db.sql('CREATE SCHEMA app_probe', [], 'pos_kernel')).rejects.toThrow(
      /permission denied/,
    );
    await db.sql('CREATE SCHEMA migrator_probe', [], 'pos_migrator');
    await db.sql('CREATE TABLE public.migrator_probe (id int)', [], 'pos_migrator');
    await db.sql(
      'DROP SCHEMA migrator_probe; DROP TABLE public.migrator_probe',
      [],
      'pos_migrator',
    );
  });

  it('refuses to run when a role has drifted to BYPASSRLS', async () => {
    await db.sql('ALTER ROLE pos_app BYPASSRLS');
    try {
      await expect(db.sql(readBootstrapRolesSql())).rejects.toThrow(
        /must be NOSUPERUSER NOBYPASSRLS: pos_app/,
      );
    } finally {
      await db.sql('ALTER ROLE pos_app NOBYPASSRLS');
    }
  });
});
