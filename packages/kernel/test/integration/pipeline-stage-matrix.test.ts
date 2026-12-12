import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';
import { STAGE_MATRIX_SCENARIOS, stageMatrix } from '../../src/testing/stage-matrix.js';
import {
  MATRIX_SQL,
  authenticatedOnlySubject,
  gatedRenameSubject,
  registerCases,
  setFeatureFlagSubject,
} from './fixtures/stage-matrix.js';

/**
 * T02-023: the stage-matrix conformance suite. Applied to the reference command `setFeatureFlag`
 * every scenario runs and passes (S02-AC-050, IF-05 done); a gated, concealing command and an
 * `AUTHENTICATED_ONLY` diagnostic without `expected` cover the gated S6 path, read-permission
 * concealment and the scenarios that do not apply (reported as skipped with their marker).
 */
let tdb: TestDatabase;
const db = () => tdb;

beforeAll(async () => {
  tdb = await createTestDatabase({ setupSql: [MATRIX_SQL] });
});

afterAll(async () => {
  await tdb.stop();
});

describe('setFeatureFlag (S02-AC-050)', () => {
  const cases = stageMatrix(setFeatureFlagSubject(db));

  it('has every scenario, and every one applies', () => {
    expect(cases.map((c) => c.scenario)).toEqual([...STAGE_MATRIX_SCENARIOS]);
    expect(cases.filter((c) => c.notApplicable !== undefined)).toEqual([]);
  });

  registerCases(cases);
});

describe('a gated command that conceals its target behind a read permission', () => {
  const cases = stageMatrix(gatedRenameSubject(db));

  it('skips only optimistic concurrency, which it does not use', () => {
    expect(
      cases.filter((c) => c.notApplicable !== undefined).map((c) => [c.scenario, c.notApplicable]),
    ).toEqual([['stale', expect.stringMatching(/^OCC skipped: /) as string]]);
  });

  registerCases(cases);
});

describe('an AUTHENTICATED_ONLY command without expected (edge cases)', () => {
  const cases = stageMatrix(authenticatedOnlySubject(db));

  it('marks deny, principal policy, concealment and OCC as not applicable', () => {
    const skipped = Object.fromEntries(
      cases.filter((c) => c.notApplicable !== undefined).map((c) => [c.scenario, c.notApplicable]),
    );
    expect(skipped).toEqual({
      principalPolicy: 'the command admits every principal type on every surface',
      deny: 'AUTHENTICATED_ONLY: the command checks no permission at S9',
      concealment:
        'the command declares no readPermission and names no aggregate: it acts on the caller’s own tenant',
      stale: 'OCC skipped: the command names no expected aggregates (expectsRevisions false)',
    });
  });

  registerCases(cases);
});
