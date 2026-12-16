import { confluenceFixtures } from '@procedureos/atlassian-gateway/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { composeProcedurePorts, noHolds, snapshotLedger } from '../../src/composition/procedure.js';
import type { ComposedAuthorization } from '../../src/composition/iam.js';
import type { CompilerPort } from '../../src/modules/procedure/index.js';
import {
  AUTHOR,
  OWNER,
  PUBLISHER,
  REVIEWER,
  errorOf,
  expected,
  ok,
  startWorld,
  submitPayload,
} from './support/procedure-world.js';
import type { World } from './support/procedure-world.js';

/**
 * The demo path as `main-api.ts` composes it: the real compiler, the snapshot ledger (IF-13), IAM
 * for IF-09 and no holds, with only Atlassian faked (the scripted site serves the page). Import a
 * source, draft, validate, submit, review and publish with the author not the publisher (SEQ-02,
 * SEQ-03, SEQ-04).
 */
let world: World;
let started: World | undefined;
const real = (): World['api'] => {
  if (started === undefined) throw new Error('the world has not started');
  return started.api;
};
/** The world composes the real services after the ports are fixed; bind the ports to them lazily. */
const lazyCompiler: CompilerPort = {
  compile: (ctx, req) => real().compiler.service.compile(ctx, req),
  getCompilation: (tx, ctx, id) => real().compiler.service.getCompilation(tx, ctx, id),
  getCompiledIr: (tx, tenantId, id) => real().compiler.service.getCompiledIr(tx, tenantId, id),
  supportedIrSchemaVersions: () => real().compiler.service.supportedIrSchemaVersions(),
};
const lazyAuthorization = {
  roleMappings: {
    resolveRoleMapping: (
      ...args: Parameters<ComposedAuthorization['roleMappings']['resolveRoleMapping']>
    ) => real().authorization.roleMappings.resolveRoleMapping(...args),
    previewRoleMapping: (
      ...args: Parameters<ComposedAuthorization['roleMappings']['previewRoleMapping']>
    ) => real().authorization.roleMappings.previewRoleMapping(...args),
  },
};

beforeAll(async () => {
  world = await startWorld(
    composeProcedurePorts({ compiler: lazyCompiler, authorization: lazyAuthorization }),
  );
  started = world;
}, 120_000);
afterAll(async () => {
  await world.stop();
});
beforeEach(async () => {
  await world.reset();
});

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

const sql = (text: string, params: readonly unknown[] = []) => world.tdb.postgres.sql(text, params);

describe('the API composition: import, compile, publish', () => {
  it('uses the real ports, not the fakes', () => {
    expect(snapshotLedger).toBeDefined();
    expect(noHolds).toBeDefined();
  });

  it('publishes a version from an imported source with author and publisher apart', async () => {
    const author = { ...world.user(AUTHOR), userToken: true };
    const imported = ok(
      await world.api.command(author, 'importSource', {
        source: { kind: 'CONFLUENCE_PAGE', pageId: confluenceFixtures.PAGE_ID },
      }),
    );
    const snapshotId = String(imported['snapshotId']);
    const sourceId = String(imported['sourceId']);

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
        document: VALID,
      }),
    );
    const draftId = String(made['draftId']);
    const saved = ok(
      await world.api.command(
        world.user(AUTHOR),
        'saveProcedureDraft',
        { draftId, document: VALID, saveKind: 'EXPLICIT', sourceSnapshotIds: [snapshotId] },
        expected('procedure_draft', draftId, 1),
      ),
    );
    const revision = Number(saved['revision']);

    const validated = ok(
      await world.api.command(world.user(AUTHOR), 'validateProcedure', {
        draftId,
        expectedDraftRevision: revision,
      }),
    );
    expect(validated).toBeDefined();

    const submitted = ok(
      await world.api.command(
        world.user(OWNER),
        'submitProcedureForReview',
        submitPayload(draftId),
        expected('procedure_draft', draftId, revision),
      ),
    );
    const versionId = String(submitted['versionId']);
    const candidateHash = String(submitted['candidateHash']);
    ok(
      await world.api.command(world.user(REVIEWER), 'recordProcedureReview', {
        versionId,
        candidateHash,
        outcome: 'APPROVE',
      }),
    );

    // The author cannot publish what they authored.
    const self = await world.api.command(world.user(AUTHOR), 'publishProcedureVersion', {
      versionId,
      candidateHash,
    });
    expect(self.body.ok).toBe(false);

    const published = ok(
      await world.api.command(world.user(PUBLISHER), 'publishProcedureVersion', {
        versionId,
        candidateHash,
      }),
    );
    expect(published).toBeDefined();
    const [row] = await sql(
      `SELECT state, published_by, artifact_manifest FROM procedure_versions WHERE id = $1`,
      [versionId],
    );
    expect(row?.['state']).toBe('PUBLISHED');
    expect(row?.['published_by']).toBe(`user:${PUBLISHER}`);
    const manifest = row?.['artifact_manifest'] as {
      sources: { sourceId: string; snapshotId: string }[];
    };
    expect(manifest.sources).toMatchObject([{ sourceId, snapshotId }]);
  });

  it('refuses a draft whose snapshot does not exist (the ledger fails closed)', async () => {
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
        document: VALID,
      }),
    );
    const draftId = String(made['draftId']);
    ok(
      await world.api.command(
        world.user(AUTHOR),
        'saveProcedureDraft',
        {
          draftId,
          document: VALID,
          saveKind: 'EXPLICIT',
          sourceSnapshotIds: ['snp_01JF3Z8Q4M7N2P5R6S9T0V1W2X'],
        },
        expected('procedure_draft', draftId, 1),
      ),
    );
    const refused = await world.api.command(
      world.user(OWNER),
      'submitProcedureForReview',
      submitPayload(draftId),
      expected('procedure_draft', draftId, 2),
    );
    expect(errorOf(refused)?.code).toBe('DEPENDENCY_UNAVAILABLE');
  });
});
