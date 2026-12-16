import type { PrefixedId, TenantId } from '@procedureos/contracts';
import { DomainRejection, KernelError } from '@procedureos/kernel';
import { trustedContext } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { composeProcedurePorts } from '../../src/composition/procedure.js';
import type { ComposedAuthorization } from '../../src/composition/iam.js';
import { createVersionReader } from '../../src/modules/procedure/index.js';
import type { CompilerPort } from '../../src/modules/procedure/index.js';
import {
  AUTHOR,
  OWNER,
  PUBLISHER,
  REVIEWER,
  expected,
  ok,
  startWorld,
  submitPayload,
} from './support/procedure-world.js';
import type { World } from './support/procedure-world.js';

/**
 * IF-25 `getArtifact` (S09): a published version serves the IR it was reviewed with, read through
 * the stored compilation and verified against the version's `irHash`; anything else fails closed.
 */
let world: World;
let started: World | undefined;
const real = (): World['api'] => {
  if (started === undefined) throw new Error('the world has not started');
  return started.api;
};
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

const DOCUMENT = {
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

/** Drafts, submits, reviews and publishes `DOCUMENT`; returns the version and its submitted IR hash. */
async function published(): Promise<{ versionId: PrefixedId<'pv'>; irHash: string }> {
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
      document: DOCUMENT,
    }),
  );
  const draftId = String(made['draftId']);
  const submitted = ok(
    await world.api.command(
      world.user(OWNER),
      'submitProcedureForReview',
      submitPayload(draftId),
      expected('procedure_draft', draftId, 1),
    ),
  );
  const versionId = submitted['versionId'] as PrefixedId<'pv'>;
  const candidateHash = String(submitted['candidateHash']);
  ok(
    await world.api.command(world.user(REVIEWER), 'recordProcedureReview', {
      versionId,
      candidateHash,
      outcome: 'APPROVE',
    }),
  );
  ok(
    await world.api.command(world.user(PUBLISHER), 'publishProcedureVersion', {
      versionId,
      candidateHash,
    }),
  );
  const [row] = await sql(`SELECT ir_hash FROM procedure_versions WHERE id = $1`, [versionId]);
  return { versionId, irHash: String(row?.['ir_hash']) };
}

const ctxOf = (tenantId: TenantId) => trustedContext({ tenantId });
const inTenant = <T>(tenantId: TenantId, fn: Parameters<World['tdb']['db']['withTenantTx']>[2]) =>
  world.tdb.db.withTenantTx(ctxOf(tenantId), {}, fn) as Promise<T>;
const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (error: unknown) => error,
  );

describe('getArtifact (IF-25)', () => {
  it('serves the published manifest and the IR it pins, verified against irHash', async () => {
    const { versionId, irHash } = await published();
    const reader = createVersionReader({ compiler: lazyCompiler });
    const tenantId = world.tenantId();
    const artifact = await world.tdb.db.withTenantTx(ctxOf(tenantId), {}, (tx) =>
      reader.getArtifact(tx, ctxOf(tenantId), versionId),
    );
    expect(artifact.integrityStatus).toBe('VERIFIED');
    expect(artifact.signatureStatus).toBe('UNSIGNED_NO_KEY');
    expect(artifact.manifest).toMatchObject({ versionId, ir: { hash: irHash } });
    expect((artifact.ir as { hashes: { irHash: string } }).hashes.irHash).toBe(irHash);
    const [row] = await sql(`SELECT artifact_hash FROM procedure_versions WHERE id = $1`, [
      versionId,
    ]);
    expect(artifact.artifactHash).toBe(row?.['artifact_hash']);

    // The runtime's context-free source reads the same artifact in the tenant's transaction.
    const pinned = await world.tdb.db.withTenantTx(ctxOf(tenantId), {}, (tx) =>
      reader.pinnedArtifact(tx, versionId),
    );
    expect(pinned).toEqual(artifact);
  });

  it('does not serve another tenant’s version, nor an unpublished one', async () => {
    const { versionId } = await published();
    const owner = world.tenantId();
    await world.reset();
    const other = world.tenantId();
    expect(other).not.toBe(owner);
    const reader = createVersionReader({ compiler: lazyCompiler });
    const crossTenant = await failure(
      inTenant(other, (tx) => reader.pinnedArtifact(tx, versionId)),
    );
    expect(crossTenant).toBeInstanceOf(DomainRejection);
    expect((crossTenant as DomainRejection).code).toBe('NOT_FOUND');
    const absent = await failure(
      inTenant(other, (tx) =>
        reader.getArtifact(tx, ctxOf(other), 'pv_01JF00000000000000000000ZZ'),
      ),
    );
    expect((absent as DomainRejection).code).toBe('NOT_FOUND');
  });

  it('fails closed when the stored IR no longer hashes to the version’s irHash', async () => {
    const { versionId } = await published();
    const tenantId = world.tenantId();
    const reader = createVersionReader({ compiler: lazyCompiler });
    // Tamper with the stored IR below the application (the table is insert-only for pos_app).
    await sql(`ALTER TABLE public.compilation_results DISABLE TRIGGER USER`);
    try {
      await sql(
        `UPDATE public.compilation_results
            SET ir = jsonb_set(ir, '{procedure,name}', '"Tampered"')
          WHERE id = (SELECT compilation_id FROM procedure_versions WHERE id = $1)`,
        [versionId],
      );
    } finally {
      await sql(`ALTER TABLE public.compilation_results ENABLE TRIGGER USER`);
    }
    const refused = await failure(inTenant(tenantId, (tx) => reader.pinnedArtifact(tx, versionId)));
    expect(refused).toBeInstanceOf(KernelError);
    expect((refused as KernelError).code).toBe('DEPENDENCY_UNAVAILABLE');
  });

  it('fails closed when the compilation the manifest names is gone', async () => {
    const { versionId } = await published();
    const tenantId = world.tenantId();
    const reader = createVersionReader({
      compiler: { getCompiledIr: () => Promise.resolve(null) },
    });
    const refused = await failure(
      inTenant(tenantId, (tx) => reader.getArtifact(tx, ctxOf(tenantId), versionId)),
    );
    expect((refused as KernelError).code).toBe('DEPENDENCY_UNAVAILABLE');
  });
});
