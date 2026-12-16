import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { CompilerPort } from '../../src/modules/procedure/index.js';
import {
  AUTHOR,
  OWNER,
  STRANGER,
  errorOf,
  expected,
  ok,
  startWorld,
  submit,
} from './support/procedure-world.js';
import type { World } from './support/procedure-world.js';

/**
 * T06-036: `validateProcedure`, the stored compilation, `getCompilationResult` and the real
 * compiler behind S09's `CompilerPort` (S06-AC-034, S06-AC-035).
 */
let world: World;
let port: CompilerPort | undefined;

/** The world composes the real compiler after S09's deps are fixed; bind S09 to it lazily. */
const real = (): CompilerPort => {
  if (port === undefined) throw new Error('the world has not started');
  return port;
};
const lazyCompiler: CompilerPort = {
  compile: (ctx, req) => real().compile(ctx, req),
  getCompilation: (tx, ctx, id) => real().getCompilation(tx, ctx, id),
  getCompiledIr: (tx, tenantId, id) => real().getCompiledIr(tx, tenantId, id),
  supportedIrSchemaVersions: () => real().supportedIrSchemaVersions(),
};

beforeAll(async () => {
  world = await startWorld({ compiler: lazyCompiler });
  port = world.api.compiler.service;
}, 120_000);
afterAll(async () => {
  await world.stop();
});
beforeEach(async () => {
  await world.reset();
});

const sql = (text: string, params: readonly unknown[] = []) => world.tdb.postgres.sql(text, params);

/** The smallest procedure that compiles without diagnostics. */
const VALID = {
  schemaVersion: '1.1',
  key: 'supplier.qualification',
  releaseVersion: '1.0.0',
  name: 'Supplier qualification',
  description: 'Qualifies a supplier.',
  domain: 'manufacturing',
  steps: [
    { id: 'start', type: 'start', name: 'Start' },
    { id: 'done', type: 'end', name: 'Done', outcome: 'success' },
  ],
  transitions: [{ id: 't01', from: 'start', to: 'done' }],
  completion: {
    requireAllApplicableExecutionGateObligations: true,
    exceptionGrantsQualification: false,
  },
};

async function draft(document?: Record<string, unknown>) {
  const created = ok(
    await world.api.command(world.user(OWNER), 'createProcedure', {
      key: 'supplier.qualification',
      name: 'Supplier qualification',
    }),
  );
  const made = ok(
    await world.api.command(world.user(AUTHOR), 'createProcedureDraft', {
      procedureId: created['procedureId'],
      origin: 'MANUAL',
      ...(document === undefined ? {} : { document }),
    }),
  );
  return { procedureId: String(created['procedureId']), draftId: String(made['draftId']) };
}

const validate = (draftId: string, revision = 1, caller = world.user(AUTHOR)) =>
  world.api.command(caller, 'validateProcedure', { draftId, expectedDraftRevision: revision });

describe('validateProcedure (S06-AC-034)', () => {
  it('stores one immutable compilation with its audit row and DraftCompiled', async () => {
    const d = await draft();
    const saved = await world.api.command(
      world.user(AUTHOR),
      'saveProcedureDraft',
      { draftId: d.draftId, saveKind: 'EXPLICIT', document: VALID },
      expected('procedure_draft', d.draftId, 1),
    );
    ok(saved);
    const first = ok(await validate(d.draftId, 2));
    expect(first).toMatchObject({
      procedureId: d.procedureId,
      draftId: d.draftId,
      draftRevision: 2,
      purpose: 'DRAFT',
      status: 'SUCCEEDED',
      counts: { error: 0 },
      irVersion: '1.0.0',
      deduplicated: false,
      diagnostics: [],
    });
    const again = ok(await validate(d.draftId, 2));
    expect(again['compilationId']).toBe(first['compilationId']);
    expect(again['deduplicated']).toBe(true);

    const tenantId = world.tenantId();
    const rows = await sql(
      `SELECT status, ir_hash, ir IS NOT NULL AS has_ir FROM compilation_results
        WHERE tenant_id = $1 AND draft_id = $2`,
      [tenantId, d.draftId],
    );
    expect(rows).toEqual([
      {
        status: 'SUCCEEDED',
        ir_hash: (first['hashes'] as Record<string, unknown>)['irHash'],
        has_ir: true,
      },
    ]);
    const events = await sql(
      `SELECT envelope->'data' AS data FROM kernel.outbox_events
        WHERE tenant_id = $1 AND event_type = 'DraftCompiled'`,
      [tenantId],
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.['data']).toMatchObject({
      draftId: d.draftId,
      compilationId: first['compilationId'],
      errorCount: 0,
      status: 'SUCCEEDED',
    });
    const audits = await sql(
      `SELECT kind FROM kernel.audit_events
        WHERE tenant_id = $1 AND action = 'validateProcedure' AND kind = 'COMMAND'`,
      [tenantId],
    );
    expect(audits).toHaveLength(2);
    await expect(
      sql(`UPDATE compilation_results SET status = 'FAILED' WHERE id = $1`, [
        first['compilationId'],
      ]),
    ).rejects.toThrow();
  });

  it('returns diagnostics for an incomplete draft and serves the stored result', async () => {
    const d = await draft();
    const result = ok(await validate(d.draftId));
    expect(result['status']).toBe('FAILED');
    const diagnostics = result['diagnostics'] as { code: string; docsAnchor: string }[];
    expect(diagnostics.map((x) => x.code)).toContain('REQUIRED_FIELD_MISSING');
    expect(diagnostics[0]?.docsAnchor).toMatch(/^docs\/COMPILER\.md#[a-z_]+$/);

    const view = ok(
      await world.api.query(world.user(AUTHOR), 'getCompilationResult', {
        compilationId: result['compilationId'],
        include: ['diagnostics', 'ir'],
      }),
    );
    expect(view).toMatchObject({ compilationId: result['compilationId'], status: 'FAILED' });
    expect(view['diagnostics']).toEqual(result['diagnostics']);
    expect(view).not.toHaveProperty('ir');

    const catalog = ok(await world.api.query(world.user(AUTHOR), 'getDiagnosticCatalog', {}));
    const entries = catalog['entries'] as { code: string }[];
    expect(entries.map((e) => e.code)).toContain('REQUIRED_FIELD_MISSING');
  });
});

describe('validateProcedure refusals (S06-AC-035)', () => {
  it('refuses strangers, stale revisions and other tenants’ drafts', async () => {
    const d = await draft();
    expect(errorOf(await validate(d.draftId, 1, world.user(STRANGER)))?.code).toBe('NOT_FOUND');
    expect(errorOf(await validate(d.draftId, 7))?.code).toBe('CONFLICT_STALE_REVISION');
    const missing = await world.api.query(world.user(AUTHOR), 'getCompilationResult', {
      compilationId: 'cmp_01J9ZQ4X8M2K7R5T3V6W9Y0A1B',
    });
    expect(errorOf(missing)?.code).toBe('NOT_FOUND');

    await world.reset();
    expect(errorOf(await validate(d.draftId))?.code).toBe('NOT_FOUND');
  });
});

describe('CompilerPort (IF-21) for S09', () => {
  it('submits a candidate compiled by the real compiler', async () => {
    const d = await draft(VALID);
    const submitted = ok(await submit(world, d.draftId, 1));
    const [version] = await sql(
      `SELECT compilation_id, ir_hash, ir_schema_version, compiler_version
         FROM procedure_versions WHERE id = $1`,
      [submitted['versionId']],
    );
    const [stored] = await sql(
      `SELECT purpose, ir_hash, compiler_version FROM compilation_results WHERE id = $1`,
      [version?.['compilation_id']],
    );
    expect(stored).toEqual({
      purpose: 'PUBLICATION',
      ir_hash: String(version?.['ir_hash']),
      compiler_version: String(version?.['compiler_version']),
    });
    expect(version?.['ir_schema_version']).toBe('1.0.0');
  });

  it('blocks a candidate whose compilation has errors', async () => {
    const d = await draft();
    const refused = await submit(world, d.draftId, 1);
    expect(errorOf(refused)?.code).toBe('PUBLICATION_BLOCKED');
  });
});
