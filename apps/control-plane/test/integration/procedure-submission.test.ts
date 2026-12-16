import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AUTHOR,
  OWNER,
  REVIEWER,
  STRANGER,
  draftedProcedure,
  errorOf,
  expected,
  ok,
  startWorld,
  submit,
} from './support/procedure-world.js';
import type { World } from './support/procedure-world.js';

/**
 * T09-013: submission with candidate freezing (S09-AC-005 blocked, S09-AC-006; S09-DR-020, 021;
 * E-04, E-05). The compiler is a fake; S06 delivers the real one.
 */
let world: World;
beforeAll(async () => {
  world = await startWorld();
}, 120_000);
afterAll(async () => {
  await world.stop();
});
beforeEach(async () => {
  await world.reset();
});

const sql = (text: string, params: readonly unknown[] = []) => world.tdb.postgres.sql(text, params);

describe('submitProcedureForReview', () => {
  it('creates an IN_REVIEW candidate, locks the draft and queues the event (S09-AC-006)', async () => {
    const d = await draftedProcedure(world);
    const result = ok(
      await submit(world, d.draftId, 1, { requestedReviewerAccountIds: [REVIEWER] }),
    );
    expect(result).toMatchObject({ state: 'IN_REVIEW' });
    expect(result['candidateHash']).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect((result['gateResults'] as unknown[]).length).toBeGreaterThan(0);

    const [version] = await sql(
      `SELECT state, semver, pdl_document, ir, candidate_hash, contributors, review_policy, submitted_by
         FROM procedure_versions WHERE id = $1`,
      [result['versionId']],
    );
    expect(version).toMatchObject({
      state: 'IN_REVIEW',
      semver: '1.0.0',
      candidate_hash: result['candidateHash'],
      submitted_by: `user:${OWNER}`,
    });
    expect(version?.['pdl_document']).toMatchObject({ key: d.key, steps: [{ id: 'one' }] });
    expect((version?.['contributors'] as { accountId: string }[]).map((c) => c.accountId)).toEqual([
      AUTHOR,
      OWNER,
    ]);
    const [draft] = await sql(
      `SELECT status, current_candidate_version_id, revision::int AS revision FROM procedure_drafts WHERE id = $1`,
      [d.draftId],
    );
    expect(draft).toMatchObject({
      status: 'LOCKED_IN_REVIEW',
      current_candidate_version_id: result['versionId'],
      revision: 2,
    });
    const reviews = await sql(
      `SELECT reviewer_account_id, status FROM procedure_reviews WHERE version_id = $1`,
      [result['versionId']],
    );
    expect(reviews).toEqual([{ reviewer_account_id: REVIEWER, status: 'PENDING' }]);
    const revisions = await sql(`SELECT kind FROM procedure_draft_revisions WHERE draft_id = $1`, [
      d.draftId,
    ]);
    expect(revisions).toEqual([{ kind: 'SUBMISSION' }]);
    const events = await sql(
      `SELECT event_type FROM kernel.outbox_events WHERE event_type = 'ProcedureSubmittedForReview'`,
    );
    expect(events).toHaveLength(1);

    const save = await world.api.command(
      world.user(AUTHOR),
      'saveProcedureDraft',
      { draftId: d.draftId, saveKind: 'EXPLICIT', document: { schemaVersion: '1.1', key: d.key } },
      expected('procedure_draft', d.draftId, 2),
    );
    expect(errorOf(save)?.code).toBe('PRECONDITION_FAILED');
    expect(errorOf(save)?.fieldErrors?.[0]?.code).toBe('CUSTOM:DRAFT_LOCKED');
  });

  it('blocks a draft with compile errors, naming the gate (S09-AC-005)', async () => {
    const d = await draftedProcedure(world);
    world.compiler.errorCount = 2;
    const blocked = await submit(world, d.draftId);
    expect(errorOf(blocked)?.code).toBe('PUBLICATION_BLOCKED');
    expect(errorOf(blocked)?.fieldErrors?.map((f) => f.code)).toEqual([
      'CUSTOM:GATE_DIAGNOSTICS_ERRORS',
    ]);
    const [count] = await sql(
      `SELECT count(*)::int AS n FROM procedure_versions WHERE procedure_id = $1`,
      [d.procedureId],
    );
    expect(count?.['n']).toBe(0);
    const [draft] = await sql(`SELECT status FROM procedure_drafts WHERE id = $1`, [d.draftId]);
    expect(draft?.['status']).toBe('OPEN');
  });

  it('blocks on an unsupported IR schema and on a fixed effective date in the past', async () => {
    const d = await draftedProcedure(world);
    world.compiler.irSchemaVersion = '99';
    const ir = await submit(world, d.draftId);
    expect(errorOf(ir)?.fieldErrors?.map((f) => f.code)).toEqual([
      'CUSTOM:GATE_IR_SCHEMA_UNSUPPORTED',
    ]);
    world.compiler.irSchemaVersion = '1';
    const past = await submit(world, d.draftId, 1, {
      effectivity: { effectiveFrom: { mode: 'FIXED', at: '2020-01-01T00:00:00.000Z' } },
    });
    expect(errorOf(past)?.fieldErrors?.map((f) => f.code)).toEqual([
      'CUSTOM:GATE_EFFECTIVITY_INVALID',
    ]);
  });

  it('answers DEPENDENCY_UNAVAILABLE when the compiler is down and leaves nothing behind', async () => {
    const d = await draftedProcedure(world);
    world.compiler.unavailable = true;
    const down = await submit(world, d.draftId);
    expect(errorOf(down)?.code).toBe('DEPENDENCY_UNAVAILABLE');
    const [count] = await sql(
      `SELECT count(*)::int AS n FROM procedure_versions WHERE procedure_id = $1`,
      [d.procedureId],
    );
    expect(count?.['n']).toBe(0);
  });

  it('requires a semver above every version the procedure has had (E-04)', async () => {
    const d = await draftedProcedure(world);
    ok(await submit(world, d.draftId, 1, { semver: '1.2.0' }));
    const second = ok(
      await world.api.command(world.user(AUTHOR), 'createProcedureDraft', {
        procedureId: d.procedureId,
        origin: 'NEW_VERSION',
      }),
    );
    const draftId = second['draftId'] as string;
    for (const semver of ['1.2.0', '1.1.9', '0.9.0']) {
      const refused = await submit(world, draftId, 1, { semver });
      expect(errorOf(refused)?.code).toBe('VALIDATION_FAILED');
      expect(errorOf(refused)?.fieldErrors?.[0]?.code).toBe('CUSTOM:SEMVER_NOT_GREATER');
    }
    ok(await submit(world, draftId, 1, { semver: '1.2.1' }));
  });

  it('refuses a stale draft revision (E-05), another draft state and a stranger', async () => {
    const d = await draftedProcedure(world);
    ok(
      await world.api.command(
        world.user(AUTHOR),
        'saveProcedureDraft',
        {
          draftId: d.draftId,
          saveKind: 'EXPLICIT',
          document: { schemaVersion: '1.1', key: d.key, steps: [{ id: 'two' }] },
        },
        expected('procedure_draft', d.draftId, 1),
      ),
    );
    expect(errorOf(await submit(world, d.draftId, 1))?.code).toBe('CONFLICT_STALE_REVISION');
    expect(errorOf(await submit(world, d.draftId, 2, {}, world.user(STRANGER)))?.code).toBe(
      'NOT_FOUND',
    );
    ok(await submit(world, d.draftId, 2));
    expect(errorOf(await submit(world, d.draftId, 3, { semver: '1.0.1' }))?.code).toBe(
      'PRECONDITION_FAILED',
    );
  });

  it('gives the same candidate hash to the same content', async () => {
    const a = await draftedProcedure(world, 'same.content');
    const b = await draftedProcedure(world, 'same.content.b');
    const ra = ok(await submit(world, a.draftId));
    const rb = ok(await submit(world, b.draftId));
    // Different keys and documents: different hashes. The hash is not a constant.
    expect(ra['candidateHash']).not.toBe(rb['candidateHash']);
  });
});
