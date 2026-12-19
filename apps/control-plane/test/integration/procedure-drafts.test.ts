import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AUTHOR,
  OWNER,
  STRANGER,
  errorOf,
  expected,
  ok,
  startWorld,
} from './support/procedure-world.js';
import type { World } from './support/procedure-world.js';

/**
 * T09-007: draft create, save and abandon over HTTP (S09-AC-003, S09-AC-004, S09-AC-005 first
 * half; S09-DR-010..015, 017; E-03).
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

const owner = () => world.user(OWNER);
const author = () => world.user(AUTHOR);
const sql = (text: string, params: readonly unknown[] = []) => world.tdb.postgres.sql(text, params);

async function procedure(key = 'supplier.qualification') {
  const created = ok(
    await world.api.command(owner(), 'createProcedure', { key, name: `Procedure ${key}` }),
  );
  return { id: created['procedureId'] as string, key };
}

const doc = (key: string, extra: Record<string, unknown> = {}) => ({
  schemaVersion: '1.1',
  key,
  steps: [],
  futureField: { kept: ['as', 'sent'] },
  ...extra,
});

async function createDraft(key = 'supplier.qualification', document?: Record<string, unknown>) {
  const p = await procedure(key);
  const result = ok(
    await world.api.command(author(), 'createProcedureDraft', {
      procedureId: p.id,
      origin: 'MANUAL',
      ...(document === undefined ? {} : { document }),
    }),
  );
  return { ...p, draftId: result['draftId'] as string };
}

const save = (
  draftId: string,
  revision: number,
  payload: Record<string, unknown>,
  caller = author(),
) =>
  world.api.command(
    caller,
    'saveProcedureDraft',
    { draftId, saveKind: 'EXPLICIT', ...payload },
    expected('procedure_draft', draftId, revision),
  );

describe('createProcedureDraft', () => {
  it('parses pasted PDL text into the draft document and refuses text that does not parse', async () => {
    const p = await procedure();
    const yamlText = 'schemaVersion: "1.1"\nkey: supplier.qualification\nsteps: []\n';
    const created = ok(
      await world.api.command(author(), 'createProcedureDraft', {
        procedureId: p.id,
        origin: 'MANUAL',
        yamlText,
      }),
    );
    const [row] = await sql(`SELECT document, yaml_text FROM procedure_drafts WHERE id = $1`, [
      created['draftId'],
    ]);
    expect(row).toMatchObject({
      document: { key: 'supplier.qualification', schemaVersion: '1.1', steps: [] },
      yaml_text: yamlText,
    });
    const broken = await world.api.command(author(), 'createProcedureDraft', {
      procedureId: p.id,
      origin: 'MANUAL',
      yamlText: 'key: [broken',
    });
    expect(errorOf(broken)?.code).toBe('VALIDATION_FAILED');
    const wrongKey = await world.api.command(author(), 'createProcedureDraft', {
      procedureId: p.id,
      origin: 'MANUAL',
      yamlText: 'schemaVersion: "1.1"\nkey: another.procedure\nsteps: []\n',
    });
    expect(errorOf(wrongKey)?.code).toBe('VALIDATION_FAILED');
  });

  it('creates an empty draft at revision 1 with the author as contributor', async () => {
    const d = await createDraft();
    const [row] = await sql(
      `SELECT status, origin, revision::int AS revision, document, contributors, node_count
         FROM procedure_drafts WHERE id = $1`,
      [d.draftId],
    );
    expect(row).toMatchObject({ status: 'OPEN', origin: 'MANUAL', revision: 1, node_count: 0 });
    expect(row?.['document']).toEqual({ schemaVersion: '1.1', key: d.key });
    expect(row?.['contributors']).toMatchObject([{ accountId: AUTHOR, saves: 1 }]);
  });

  it('keeps the document as sent, unknown fields included', async () => {
    const d = await createDraft('kept.fields', doc('kept.fields'));
    const [row] = await sql(`SELECT document FROM procedure_drafts WHERE id = $1`, [d.draftId]);
    expect(row?.['document']).toEqual(doc('kept.fields'));
  });

  it('refuses a document with another key, a stranger, and an unknown base version', async () => {
    const p = await procedure('other.key');
    const wrong = await world.api.command(author(), 'createProcedureDraft', {
      procedureId: p.id,
      origin: 'MANUAL',
      document: doc('not.the.key'),
    });
    expect(errorOf(wrong)?.code).toBe('VALIDATION_FAILED');
    const denied = await world.api.command(world.user(STRANGER), 'createProcedureDraft', {
      procedureId: p.id,
      origin: 'MANUAL',
    });
    expect(errorOf(denied)?.code).toBe('NOT_FOUND');
    const base = await world.api.command(author(), 'createProcedureDraft', {
      procedureId: p.id,
      origin: 'NEW_VERSION',
      baseVersionId: 'pv_00000000000000000000000000',
    });
    expect(errorOf(base)?.code).toBe('VALIDATION_FAILED');
  });

  it('refuses a sixth open draft with DRAFT_LIMIT (E-03)', async () => {
    const p = await procedure('limit.test');
    for (let i = 0; i < 5; i += 1) {
      ok(
        await world.api.command(author(), 'createProcedureDraft', {
          procedureId: p.id,
          origin: 'MANUAL',
        }),
      );
    }
    const sixth = await world.api.command(author(), 'createProcedureDraft', {
      procedureId: p.id,
      origin: 'MANUAL',
    });
    expect(errorOf(sixth)?.code).toBe('PRECONDITION_FAILED');
    expect(errorOf(sixth)?.fieldErrors?.[0]?.code).toBe('CUSTOM:DRAFT_LIMIT');
  });

  it('refuses a draft of an archived procedure', async () => {
    const p = await procedure('archived.test');
    ok(
      await world.api.command(
        owner(),
        'archiveProcedure',
        { procedureId: p.id },
        expected('procedure', p.id, 1),
      ),
    );
    const refused = await world.api.command(author(), 'createProcedureDraft', {
      procedureId: p.id,
      origin: 'MANUAL',
    });
    expect(errorOf(refused)?.code).toBe('PRECONDITION_FAILED');
  });
});

describe('saveProcedureDraft', () => {
  it('saves a document that does not compile and bumps the revision (S09-AC-003, AC-005)', async () => {
    const d = await createDraft();
    const document = doc(d.key, { steps: [{ id: 'not-valid-pdl' }] });
    world.compiler.errorCount = 3;
    const saved = ok(await save(d.draftId, 1, { document }));
    expect(saved['revision']).toBe(2);
    expect(saved['documentHash']).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(saved['revisionSnapshotId']).toMatch(/^drv_/);
    const [row] = await sql(
      `SELECT document, node_count, last_save_kind, contributors FROM procedure_drafts WHERE id = $1`,
      [d.draftId],
    );
    expect(row).toMatchObject({ node_count: 1, last_save_kind: 'EXPLICIT' });
    expect(row?.['document']).toEqual(document);
    expect(row?.['contributors']).toMatchObject([{ accountId: AUTHOR, saves: 2 }]);
  });

  it('is deterministic: the same document hashes the same however its keys are ordered', async () => {
    const d = await createDraft();
    const a = ok(
      await save(d.draftId, 1, { document: { key: d.key, schemaVersion: '1.1', z: 1, a: 2 } }),
    );
    const b = ok(
      await save(d.draftId, 2, { document: { a: 2, z: 1, schemaVersion: '1.1', key: d.key } }),
    );
    expect(b['documentHash']).toBe(a['documentHash']);
  });

  it('keeps no snapshot for an autosave, one for every other kind', async () => {
    const d = await createDraft();
    const auto = ok(await save(d.draftId, 1, { document: doc(d.key), saveKind: 'AUTOSAVE' }));
    expect(auto['revisionSnapshotId']).toBeUndefined();
    const checkpoint = ok(
      await save(d.draftId, 2, { document: doc(d.key), saveKind: 'CHECKPOINT' }),
    );
    expect(checkpoint['revisionSnapshotId']).toMatch(/^drv_/);
    const [count] = await sql(
      `SELECT count(*)::int AS n FROM procedure_draft_revisions WHERE draft_id = $1`,
      [d.draftId],
    );
    expect(count?.['n']).toBe(1);
  });

  it('refuses a stale revision (S09-AC-004), a missing expected, and another key', async () => {
    const d = await createDraft();
    ok(await save(d.draftId, 1, { document: doc(d.key) }));
    const stale = await save(d.draftId, 1, { document: doc(d.key) });
    expect(errorOf(stale)?.code).toBe('CONFLICT_STALE_REVISION');
    const wrongKey = await save(d.draftId, 2, { document: doc('another.key') });
    expect(errorOf(wrongKey)?.code).toBe('VALIDATION_FAILED');
    const missing = await world.api.command(author(), 'saveProcedureDraft', {
      draftId: d.draftId,
      saveKind: 'EXPLICIT',
      document: doc(d.key),
    });
    expect(errorOf(missing)?.code).toBe('VALIDATION_FAILED');
  });

  it('refuses more than 1000 nodes', async () => {
    const d = await createDraft();
    const steps = Array.from({ length: 1001 }, (_, i) => ({ id: `s${String(i)}` }));
    const refused = await save(d.draftId, 1, { document: doc(d.key, { steps }) });
    expect(errorOf(refused)?.code).toBe('VALIDATION_FAILED');
  });

  it('with yamlValid=false accepts only the same document (S08-DR-025)', async () => {
    const d = await createDraft();
    const first = ok(await save(d.draftId, 1, { document: doc(d.key) }));
    const same = await save(d.draftId, 2, {
      document: doc(d.key),
      yamlValid: false,
      yamlText: 'key: [broken',
    });
    expect(same.body.ok).toBe(true);
    const [row] = await sql(
      `SELECT yaml_valid, yaml_text, document_hash FROM procedure_drafts WHERE id = $1`,
      [d.draftId],
    );
    expect(row).toMatchObject({
      yaml_valid: false,
      yaml_text: 'key: [broken',
      document_hash: first['documentHash'],
    });
    const changed = await save(d.draftId, 3, {
      document: doc(d.key, { name: 'changed' }),
      yamlValid: false,
      yamlText: 'key: [broken',
    });
    expect(errorOf(changed)?.code).toBe('VALIDATION_FAILED');
  });

  it('hides the draft from a stranger and refuses a save after abandon', async () => {
    const d = await createDraft();
    const denied = await save(d.draftId, 1, { document: doc(d.key) }, world.user(STRANGER));
    expect(errorOf(denied)?.code).toBe('NOT_FOUND');
    ok(
      await world.api.command(
        author(),
        'abandonProcedureDraft',
        { draftId: d.draftId },
        expected('procedure_draft', d.draftId, 1),
      ),
    );
    const closed = await save(d.draftId, 2, { document: doc(d.key) });
    expect(errorOf(closed)?.code).toBe('PRECONDITION_FAILED');
    expect(errorOf(closed)?.fieldErrors?.[0]?.code).toBe('CUSTOM:DRAFT_CLOSED');
  });
});

describe('editing a draft as text', () => {
  const read = (draftId: string, caller = author()) =>
    world.api.query(caller, 'getProcedureDraft', { draftId });

  it('gives a draft saved as a document as text, in reading order', async () => {
    const d = await createDraft();
    const document = doc(d.key, { steps: [{ type: 'end', name: 'Done', id: 'done' }] });
    ok(await save(d.draftId, 1, { document }));
    const view = ok(await read(d.draftId));
    expect(view).toMatchObject({
      id: d.draftId,
      procedureId: d.id,
      status: 'OPEN',
      origin: 'MANUAL',
      revision: 2,
      yamlValid: true,
      document,
    });
    expect(view['yamlText']).toContain(
      ['steps:', '  - id: done', '    type: end', '    name: Done', ''].join('\n'),
    );
  });

  it('saves edited text alone and gives the same text back, comments included', async () => {
    const d = await createDraft();
    const yamlText = `# mine\nschemaVersion: '1.1'\nkey: ${d.key}\nname: Edited\nsteps: []\n`;
    ok(await save(d.draftId, 1, { yamlText }));
    expect(ok(await read(d.draftId))).toMatchObject({
      yamlText,
      document: { key: d.key, name: 'Edited', steps: [] },
      revision: 2,
      contributors: [{ accountId: AUTHOR, saves: 2 }],
    });
  });

  it('refuses text that does not parse with its line, and keeps the draft', async () => {
    const d = await createDraft();
    const broken = await save(d.draftId, 1, {
      yamlText: `schemaVersion: '1.1'\nkey: ${d.key}\nsteps: [broken\n`,
    });
    expect(errorOf(broken)?.code).toBe('VALIDATION_FAILED');
    expect(errorOf(broken)?.fieldErrors).toMatchObject([
      { path: 'payload.yamlText', code: 'CUSTOM:YAML_INVALID' },
      { path: expect.stringMatching(/^payload\.yamlText\.lines\[\d+\]$/) as string },
    ]);
    expect(errorOf(await save(d.draftId, 1, {}))?.fieldErrors?.[0]).toMatchObject({
      path: 'payload.document',
      code: 'REQUIRED',
    });
    expect(ok(await read(d.draftId))['revision']).toBe(1);
  });

  it('lists the open drafts of a procedure, last edited first', async () => {
    const first = await createDraft();
    const second = ok(
      await world.api.command(author(), 'createProcedureDraft', {
        procedureId: first.id,
        origin: 'MANUAL',
      }),
    );
    ok(
      await save(first.draftId, 1, { document: doc(first.key, { steps: [{ id: 'a' }] }) }, owner()),
    );
    const list = async (caller = author()) =>
      world.api.query(caller, 'listProcedureDrafts', { procedureId: first.id });
    expect(ok(await list())['items']).toMatchObject([
      { draftId: first.draftId, stepCount: 1, lastEditedBy: OWNER, revision: 2 },
      { draftId: second['draftId'], stepCount: 0, lastEditedBy: AUTHOR, revision: 1 },
    ]);
    ok(
      await world.api.command(
        author(),
        'abandonProcedureDraft',
        { draftId: second['draftId'] },
        expected('procedure_draft', second['draftId'], 1),
      ),
    );
    expect(ok(await list())['items']).toHaveLength(1);
    expect((await list(world.user(STRANGER))).body.ok).toBe(false);
    expect((await read(first.draftId, world.user(STRANGER))).body.ok).toBe(false);
  });
});

describe('abandonProcedureDraft', () => {
  it('abandons an open draft once', async () => {
    const d = await createDraft();
    const result = ok(
      await world.api.command(
        author(),
        'abandonProcedureDraft',
        { draftId: d.draftId },
        expected('procedure_draft', d.draftId, 1),
      ),
    );
    expect(result['status']).toBe('ABANDONED');
    const again = await world.api.command(
      author(),
      'abandonProcedureDraft',
      { draftId: d.draftId },
      expected('procedure_draft', d.draftId, 2),
    );
    expect(errorOf(again)?.code).toBe('PRECONDITION_FAILED');
  });
});
