import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  ADMIN,
  AUTHOR,
  OWNER,
  PUBLISHER,
  approvedVersion,
  errorOf,
  ok,
  publish,
  review,
  startWorld,
  submit,
  submittedVersion,
  REVIEWER,
} from './support/procedure-world.js';
import type { World } from './support/procedure-world.js';

/**
 * T09-020: the publication transaction (S09-AC-010, S09-AC-013, S09-AC-048; S09-DR-030..038; E-08).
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

/** An independent JCS for plain JSON: sorted keys, no whitespace. */
const jcs = (value: unknown): string =>
  Array.isArray(value)
    ? `[${value.map(jcs).join(',')}]`
    : typeof value === 'object' && value !== null
      ? `{${Object.keys(value)
          .sort()
          .map((k) => `${JSON.stringify(k)}:${jcs((value as Record<string, unknown>)[k])}`)
          .join(',')}}`
      : JSON.stringify(value);

describe('publishProcedureVersion', () => {
  it('publishes an approved candidate and records an artifact hash that re-hashes (S09-AC-010, AC-013)', async () => {
    const v = await approvedVersion(world);
    const result = ok(await publish(world, PUBLISHER, v.versionId, v.candidateHash));
    expect(result).toMatchObject({ state: 'PUBLISHED', signatureStatus: 'UNSIGNED_NO_KEY' });
    expect(result['artifactHash']).toMatch(/^sha256:[0-9a-f]{64}$/);

    const [row] = await sql(
      `SELECT state, artifact_manifest, artifact_hash, signature_status, published_by, effective_from,
              published_at, approvals_digest FROM procedure_versions WHERE id = $1`,
      [v.versionId],
    );
    expect(row).toMatchObject({
      state: 'PUBLISHED',
      signature_status: 'UNSIGNED_NO_KEY',
      published_by: `user:${PUBLISHER}`,
      artifact_hash: result['artifactHash'],
    });
    const digest = createHash('sha256')
      .update(jcs(row?.['artifact_manifest']), 'utf8')
      .digest('hex');
    expect(`sha256:${digest}`).toBe(row?.['artifact_hash']);
    expect(row?.['artifact_manifest']).toMatchObject({
      versionId: v.versionId,
      candidateHash: v.candidateHash,
      publishedBy: PUBLISHER,
      contributors: [AUTHOR, OWNER],
    });

    const [draft] = await sql(`SELECT status FROM procedure_drafts WHERE id = $1`, [v.draftId]);
    expect(draft?.['status']).toBe('CLOSED_PUBLISHED');
    const [procedure] = await sql(
      `SELECT latest_published_version_id, latest_published_semver FROM procedures WHERE id = $1`,
      [v.procedureId],
    );
    expect(procedure).toEqual({
      latest_published_version_id: v.versionId,
      latest_published_semver: '1.0.0',
    });
    const events = await sql(
      `SELECT event_type FROM kernel.outbox_events WHERE event_type = 'ProcedureVersionPublished'`,
    );
    expect(events).toHaveLength(1);

    // The published row is immutable (S09-AC-014): the app role cannot change its content.
    await expect(
      sql(`UPDATE procedure_versions SET release_notes = 'x' WHERE id = $1`, [v.versionId]),
    ).rejects.toMatchObject({ code: 'P0901' });
  });

  it('refuses a candidate that is not approved, and a wrong candidate hash', async () => {
    const v = await submittedVersion(world);
    expect(errorOf(await publish(world, PUBLISHER, v.versionId, v.candidateHash))?.code).toBe(
      'PRECONDITION_FAILED',
    );
    ok(await review(world, REVIEWER, v.versionId, v.candidateHash));
    const wrong = await publish(world, PUBLISHER, v.versionId, `sha256:${'b'.repeat(64)}`);
    expect(errorOf(wrong)?.code).toBe('PUBLICATION_BLOCKED');
    expect(errorOf(wrong)?.fieldErrors?.map((f) => f.code)).toContain(
      'CUSTOM:GATE_CANDIDATE_HASH_MISMATCH',
    );
    const [state] = await sql(`SELECT state FROM procedure_versions WHERE id = $1`, [v.versionId]);
    expect(state?.['state']).toBe('APPROVED');
  });

  it('blocks on unresolved material clauses and leaves the candidate approved', async () => {
    const v = await approvedVersion(world);
    world.ledger.unresolved = [{ clauseId: 'cls_1', anchor: 'a' }];
    const blocked = await publish(world, PUBLISHER, v.versionId, v.candidateHash);
    expect(errorOf(blocked)?.code).toBe('PUBLICATION_BLOCKED');
    expect(errorOf(blocked)?.fieldErrors?.map((f) => f.code)).toEqual([
      'CUSTOM:GATE_UNRESOLVED_MATERIAL_CLAUSES',
    ]);
    world.ledger.unresolved = [];
    ok(await publish(world, PUBLISHER, v.versionId, v.candidateHash));
  });

  it('does not let a contributor publish their own candidate (S09-AC-008 publish part)', async () => {
    const v = await approvedVersion(world);
    ok(
      await world.api.command(
        { site: world.site(), accountId: ADMIN, userToken: true },
        'assignRole',
        {
          roleKey: 'PUBLISHER_CONTROL_OWNER',
          principal: { type: 'USER', id: OWNER },
        },
      ),
    );
    world.api.expirePolicyCache();
    const own = await publish(world, OWNER, v.versionId, v.candidateHash);
    expect(['SOD_VIOLATION', 'PUBLICATION_BLOCKED', 'FORBIDDEN']).toContain(errorOf(own)?.code);
    const [state] = await sql(`SELECT state FROM procedure_versions WHERE id = $1`, [v.versionId]);
    expect(state?.['state']).toBe('APPROVED');
  });

  it('refuses a publisher without the permission', async () => {
    const v = await approvedVersion(world);
    const denied = await publish(world, REVIEWER, v.versionId, v.candidateHash);
    expect(['FORBIDDEN', 'NOT_FOUND']).toContain(errorOf(denied)?.code);
  });

  it('blocks a second version whose base is not the latest published (lost update)', async () => {
    const first = await approvedVersion(world, 'two.versions');
    ok(await publish(world, PUBLISHER, first.versionId, first.candidateHash));
    // Without a named base, a new draft is based on the latest published version (the web's
    // draft form names none).
    const newDraft = async () =>
      ok(
        await world.api.command(world.user(AUTHOR), 'createProcedureDraft', {
          procedureId: first.procedureId,
          origin: 'NEW_VERSION',
        }),
      )['draftId'] as string;
    const staleDraft = await newDraft();
    const based = await newDraft();
    const next = ok(await submit(world, based, 1, { semver: '1.1.0' }));
    ok(await review(world, REVIEWER, next['versionId'] as string, next['candidateHash'] as string));
    ok(
      await publish(world, PUBLISHER, next['versionId'] as string, next['candidateHash'] as string),
    );
    const [defaulted] = await sql(`SELECT base_version_id FROM procedure_versions WHERE id = $1`, [
      next['versionId'],
    ]);
    expect(defaulted?.['base_version_id']).toBe(first.versionId);

    // The other draft was based on 1.0.0 too; 1.1.0 has been published since.
    const stale = ok(await submit(world, staleDraft, 1, { semver: '1.2.0' }));
    ok(
      await review(world, REVIEWER, stale['versionId'] as string, stale['candidateHash'] as string),
    );
    const blocked = await publish(
      world,
      PUBLISHER,
      stale['versionId'] as string,
      stale['candidateHash'] as string,
    );
    expect(errorOf(blocked)?.fieldErrors?.map((f) => f.code)).toEqual([
      'CUSTOM:GATE_BASE_VERSION_OUTDATED',
    ]);
    const [latest] = await sql(`SELECT latest_published_semver FROM procedures WHERE id = $1`, [
      first.procedureId,
    ]);
    expect(latest?.['latest_published_semver']).toBe('1.1.0');
  });

  it('publishes only once', async () => {
    const v = await approvedVersion(world);
    ok(await publish(world, PUBLISHER, v.versionId, v.candidateHash));
    const again = await publish(world, PUBLISHER, v.versionId, v.candidateHash);
    expect(errorOf(again)?.code).toBe('PRECONDITION_FAILED');
  });
});
