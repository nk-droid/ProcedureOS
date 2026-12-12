import fc from 'fast-check';
import type { FlagValue, PrefixedId } from '@procedureos/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Secret } from '../../src/config/secret.js';
import { Database } from '../../src/db/tx.js';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';
import { concurrentDuplicates } from '../../src/testing/stage-matrix.js';
import type { StageMatrixWorld } from '../../src/testing/stage-matrix.js';
import {
  BOOLEAN_FLAG,
  LAYOUTS,
  LAYOUT_FLAG,
  REASON,
  seedOverride,
  setFeatureFlagSubject,
} from './fixtures/stage-matrix.js';

/**
 * T02-023: 20 identical requests sent at once have exactly one effect and the same response
 * (S02-AC-013, NFR-REL-002, INV-08), whatever the request: creating, updating or deleting an
 * override of either flag type, naming its revision or not.
 */
let tdb: TestDatabase;
/** An app pool that admits all 20 requests at once, so they truly race at S10. */
let wide: Database;
const DUPLICATES = 20;
/** Property runs; `POS_PROPERTY_RUNS` raises them for a soak. */
const RUNS = Number(process.env['POS_PROPERTY_RUNS'] ?? '25');

beforeAll(async () => {
  tdb = await createTestDatabase();
  wide = new Database({
    POS_ROLE: 'api',
    POS_INSTANCE_ID: 'idempotency-property',
    DATABASE_URL_APP: new Secret(tdb.postgres.url('pos_app')),
    DATABASE_URL_KERNEL: new Secret(tdb.postgres.url('pos_kernel')),
    DB_POOL_APP_MAX: DUPLICATES + 4,
    DB_POOL_KERNEL_MAX: 2,
    DB_SSL_MODE: 'disable',
  });
});

afterAll(async () => {
  await wide.end();
  await tdb.stop();
});

type Sample = {
  readonly key: typeof BOOLEAN_FLAG | typeof LAYOUT_FLAG;
  /** The override's revision before the burst; none when absent. */
  readonly existing: number | undefined;
  readonly remove: boolean;
  readonly pick: number;
};

const samples: fc.Arbitrary<Sample> = fc.record({
  key: fc.constantFrom(BOOLEAN_FLAG, LAYOUT_FLAG),
  existing: fc.option(fc.integer({ min: 1, max: 5 }), { nil: undefined }),
  remove: fc.boolean(),
  pick: fc.nat({ max: 5 }),
});

const valueOf = (sample: Sample): FlagValue | null => {
  if (sample.remove) return null;
  if (sample.key === BOOLEAN_FLAG) return { type: 'boolean', enabled: sample.pick % 2 === 0 };
  return { type: 'variant', variant: LAYOUTS[sample.pick % LAYOUTS.length] ?? 'compact' };
};

const initialOf = (sample: Sample): FlagValue =>
  sample.key === BOOLEAN_FLAG
    ? { type: 'boolean', enabled: true }
    : { type: 'variant', variant: 'compact' };

type Override = { id: string; value: unknown; revision: number };

const overrides = (tenantId: string) =>
  tdb.postgres.sql<Override>(
    `SELECT id, value, revision::int AS revision FROM kernel.feature_flags
      WHERE tenant_id = $1 ORDER BY id`,
    [tenantId],
  );

describe('concurrent duplicates (S02-AC-013)', () => {
  it(`${String(DUPLICATES)} identical setFeatureFlag requests commit one effect`, async () => {
    await fc.assert(
      fc.asyncProperty(samples, async (sample) => {
        const value = valueOf(sample);
        let seeded: PrefixedId<'ffl'> | undefined;
        const subject = setFeatureFlagSubject(() => tdb, {
          expectsRevisions: sample.existing !== undefined,
          async arrange(world: StageMatrixWorld) {
            const payload = { key: sample.key, value, reason: REASON };
            if (sample.existing === undefined) return { payload };
            const id = await seedOverride(
              world.db,
              world.tenantId,
              sample.key,
              initialOf(sample),
              sample.existing,
            );
            seeded = id;
            return {
              payload,
              expected: [{ aggregate: 'feature_flag', id, revision: sample.existing }],
            };
          },
        });

        const outcome = await concurrentDuplicates(subject, {
          count: DUPLICATES,
          database: wide,
        });

        const rows = await overrides(outcome.tenantId);
        const revision = sample.existing === undefined ? 1 : sample.existing + 1;
        const flagId = value === null ? null : (seeded ?? rows[0]?.id ?? 'missing');
        expect(rows).toEqual(flagId === null ? [] : [{ id: flagId, value, revision }]);
        expect(outcome.body.result).toEqual(
          flagId === null ? { flagId: null, revision: 0 } : { flagId, revision },
        );
        expect(outcome.body.revisions).toEqual(
          flagId === null ? {} : { [`feature_flag:${flagId}`]: revision },
        );
      }),
      { numRuns: RUNS },
    );
  });
});
