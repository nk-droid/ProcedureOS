import { createTestDatabase } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startAdministrationApi } from './support/administration-api.js';
import type { AdministrationApi, Caller } from './support/administration-api.js';
import { contiguousMigrations } from './runtime-migrations-dir.js';

/*
 * The sample workspace carries dated evidence, and its contracts refuse evidence that is too old.
 * It has to load for as long as the app can be installed, not only in the weeks after the sample
 * was written, so this loads it with the clock well past that.
 */
const LATER = '2027-03-20T10:00:00.000Z';

let tdb: TestDatabase;
let api: AdministrationApi;
let judge: Caller;

beforeAll(async () => {
  tdb = await createTestDatabase({ migrationsDir: contiguousMigrations() });
  api = await startAdministrationApi(tdb, { now: LATER, environment: 'production', sample: true });
  const site = api.site();
  site.accounts.set('557058:judge-0002', 'Jo Judge');
  site.admins.add('557058:judge-0002');
  judge = { site, accountId: '557058:judge-0002', userToken: true };
}, 240_000);

afterAll(async () => {
  await api.stop();
  await tdb.stop();
});

it('loads months after the sample was written', async () => {
  const response = await api.command(judge, 'loadSampleWorkspace', {});
  expect(api.sampleFailures).toEqual([]);
  expect(response.body).toMatchObject({ ok: true, result: { status: 'READY', created: true } });
});
