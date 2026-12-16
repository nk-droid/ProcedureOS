import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AUTHOR,
  OWNER,
  PUBLISHER,
  REVIEWER,
  approvedVersion,
  errorOf,
  ok,
  publish,
  review,
  startWorld,
  submit,
} from './support/procedure-world.js';
import type { World } from './support/procedure-world.js';

/**
 * T09-022: selectEligibleVersion over the preview query (S09-AC-016 selection part, S09-AC-017,
 * S09-AC-018, S09-AC-019; E-16, E-17). Time is the command clock (2026-12-16T10:00:00Z).
 */
const holds: { current: { holdId: string; reasonKey: string }[] } = { current: [] };
let world: World;
beforeAll(async () => {
  world = await startWorld({ holds: { activeHolds: () => Promise.resolve(holds.current) } });
}, 120_000);
afterAll(async () => {
  await world.stop();
});
beforeEach(async () => {
  holds.current = [];
  await world.reset();
});

const sql = (text: string, params: readonly unknown[] = []) => world.tdb.postgres.sql(text, params);
const FUTURE = '2026-12-17T00:00:00.000Z';

const preview = async (
  key: string,
  at: string | undefined,
  dimensions: Record<string, string> = {},
) => {
  const response = await world.api.query(world.user(OWNER), 'getEligibleVersionPreview', {
    procedureKey: key,
    scope: { dimensions },
    ...(at === undefined ? {} : { at }),
  });
  return ok(response);
};

/** Publishes a further version of the procedure of `first`, based on the latest. */
async function publishNext(
  first: { procedureId: string },
  baseVersionId: string,
  semver: string,
  extra: Record<string, unknown> = {},
) {
  const draft = ok(
    await world.api.command(world.user(AUTHOR), 'createProcedureDraft', {
      procedureId: first.procedureId,
      origin: 'NEW_VERSION',
      baseVersionId,
    }),
  );
  const submitted = ok(await submit(world, draft['draftId'] as string, 1, { semver, ...extra }));
  const versionId = submitted['versionId'] as string;
  const candidateHash = submitted['candidateHash'] as string;
  ok(await review(world, REVIEWER, versionId, candidateHash));
  ok(await publish(world, PUBLISHER, versionId, candidateHash));
  return versionId;
}

describe('selectEligibleVersion', () => {
  it('selects the published version, and none before it is effective', async () => {
    const v = await approvedVersion(world, 'select.basic');
    ok(await publish(world, PUBLISHER, v.versionId, v.candidateHash));
    expect(await preview('select.basic', undefined)).toMatchObject({
      outcome: 'SELECTED',
      versionId: v.versionId,
      semver: '1.0.0',
    });
    const early = await preview('select.basic', '2026-01-01T00:00:00.000Z');
    expect(early).toMatchObject({
      outcome: 'NO_ELIGIBLE_VERSION',
      reasons: [{ code: 'NOT_YET_EFFECTIVE' }],
    });
  });

  it('switches to the newer version exactly at its effective_from (S09-AC-016)', async () => {
    const first = await approvedVersion(world, 'select.switch');
    ok(await publish(world, PUBLISHER, first.versionId, first.candidateHash));
    const second = await publishNext(first, first.versionId, '1.1.0', {
      effectivity: { effectiveFrom: { mode: 'FIXED', at: FUTURE } },
    });
    expect(await preview('select.switch', undefined)).toMatchObject({ versionId: first.versionId });
    expect(await preview('select.switch', '2026-12-16T23:59:59.000Z')).toMatchObject({
      versionId: first.versionId,
    });
    expect(await preview('select.switch', FUTURE)).toMatchObject({
      outcome: 'SELECTED',
      versionId: second,
    });
  });

  it('does not fall back when the governing version is suspended or retired (S09-AC-018)', async () => {
    const first = await approvedVersion(world, 'select.nofallback');
    ok(await publish(world, PUBLISHER, first.versionId, first.candidateHash));
    const second = await publishNext(first, first.versionId, '1.1.0');
    await sql(`UPDATE procedure_versions SET state = 'SUSPENDED' WHERE id = $1`, [second]);
    expect(await preview('select.nofallback', undefined)).toMatchObject({
      outcome: 'NO_ELIGIBLE_VERSION',
      reasons: [{ code: 'GOVERNING_VERSION_SUSPENDED', versionId: second }],
    });
    await sql(`UPDATE procedure_versions SET state = 'PUBLISHED' WHERE id = $1`, [second]);
    expect(await preview('select.nofallback', undefined)).toMatchObject({ versionId: second });
    await sql(`UPDATE procedure_versions SET state = 'RETIRED' WHERE id = $1`, [second]);
    expect(await preview('select.nofallback', undefined)).toMatchObject({
      reasons: [{ code: 'GOVERNING_VERSION_RETIRED' }],
    });
  });

  it('matches applicability and reports a missing scope dimension (E-16)', async () => {
    const v = await approvedVersion(world, 'select.scope', {
      applicability: {
        kind: 'DIMENSIONS',
        constraints: [{ dimension: 'plant', anyOf: ['p1', 'p2'] }],
      },
    });
    ok(await publish(world, PUBLISHER, v.versionId, v.candidateHash));
    expect(await preview('select.scope', undefined, { plant: 'p2' })).toMatchObject({
      outcome: 'SELECTED',
    });
    expect(await preview('select.scope', undefined, { plant: 'p9' })).toMatchObject({
      reasons: [{ code: 'APPLICABILITY_NOT_MATCHED' }],
    });
    expect(await preview('select.scope', undefined, {})).toMatchObject({
      reasons: [{ code: 'SCOPE_DIMENSION_MISSING' }],
    });
  });

  it('answers BLOCKED while an operational hold is active (S09-AC-019)', async () => {
    const v = await approvedVersion(world, 'select.hold');
    ok(await publish(world, PUBLISHER, v.versionId, v.candidateHash));
    holds.current = [{ holdId: 'hld_1', reasonKey: 'x' }];
    expect(await preview('select.hold', undefined)).toMatchObject({
      outcome: 'BLOCKED',
      versionId: v.versionId,
      holdIds: ['hld_1'],
    });
  });

  it('reports an unknown procedure and a version still in review as nothing eligible', async () => {
    expect(await preview('no.such.procedure', undefined)).toMatchObject({
      reasons: [{ code: 'PROCEDURE_NOT_FOUND' }],
    });
    await approvedVersion(world, 'select.unpublished');
    expect(await preview('select.unpublished', undefined)).toMatchObject({
      reasons: [{ code: 'NO_PUBLISHED_VERSION' }],
    });
    expect(
      errorOf(
        await world.api.query(world.user('557058:stranger-0009'), 'getEligibleVersionPreview', {
          procedureKey: 'x',
          scope: { dimensions: {} },
        }),
      )?.code,
    ).toBeDefined();
  });
});
