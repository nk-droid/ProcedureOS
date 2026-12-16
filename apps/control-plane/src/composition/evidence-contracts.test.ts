import type { Tx } from '@procedureos/contracts';
import { DomainRejection } from '@procedureos/kernel';
import { describe, expect, it } from 'vitest';
import { fromPackageContract } from '../modules/evidence/index.js';
import type { PackageEvidenceContract } from '../modules/evidence/index.js';
import { evidenceContractSource } from './evidence.js';
import { ManufacturingEvidenceContract, manufacturingCompileCatalog } from './industry.js';

const PACKAGE = 'procedureos.manufacturing.supplier-quality';
const catalog = manufacturingCompileCatalog();
const installed = catalog.package(PACKAGE, '1.1.0')?.exports.evidenceContracts ?? {};
const tx = {} as Tx;
const VERSION = 'pv_01JF0000000000000000000000' as const;

const mapped = (ref: string) =>
  fromPackageContract(
    ManufacturingEvidenceContract.parse(installed[ref]?.content) as PackageEvidenceContract,
  );

describe('S19 evidence contracts as S12 V1 definitions', () => {
  it('maps every installed contract', () => {
    expect(Object.keys(installed)).toHaveLength(7);
    for (const ref of Object.keys(installed)) expect(mapped(ref).ref).toBe(ref);
  });

  it('keeps the containment contract: types, bounds, enum, freshness and verifier', () => {
    const c = mapped('evidence:scoped-containment@1.0.0');
    expect(c.title).toBe('Scoped containment');
    expect(c.acceptedTypes).toEqual(['STRUCTURED_VALUE', 'DOCUMENT_REFERENCE', 'JIRA_REFERENCE']);
    expect(c.fields['containmentActions']).toMatchObject({ type: 'string', maxLength: 4000 });
    expect(c.fields['containmentStatus']).toMatchObject({ type: 'enum', values: ['CONTAINED'] });
    expect(c.fields['quarantinedQuantity']?.type).toBe('decimal');
    expect(c.fields['containmentEffectiveAt']?.type).toBe('datetime_utc');
    expect(c.fields['findingRefs']?.type).toBe('json');
    expect(c.freshness).toMatchObject({ observedAtField: 'containmentEffectiveAt' });
    expect(c.verification.verifiers).toEqual(['adapter:jira-scoped-quality@1.0.0']);
    expect(c.verification.reviewerAuthority?.independence).toBe('NOT_SUBMITTER_NOT_REQUESTER');
  });

  it('keeps paths into objects and array items', () => {
    const compliance = mapped('evidence:compliance-review@1.0.0');
    expect(compliance.scopeBinding.dimensions[0]?.claimFrom).toBe(
      'fields.qualityCertification.appliesToSupplierId',
    );
    expect(compliance.freshness?.expiresAtField).toBe('qualityCertification.expiryDate');
    const identity = mapped('evidence:supplier-identity@1.0.0');
    expect(identity.freshness?.expiresAtField).toBe('documents[].expiryDate');
  });
});

describe('evidenceContractSource', () => {
  const pinnedIr = (contentHash: unknown) => ({
    evidenceContracts: [],
    dependencies: {
      refs: [
        {
          ref: 'evidence:scoped-containment@1.0.0',
          kind: 'evidence',
          contentHash,
          origin: `PACKAGE:${PACKAGE}@1.0.0`,
        },
      ],
    },
  });
  const source = (ir: unknown) =>
    evidenceContractSource({
      artifacts: { pinnedArtifact: () => Promise.resolve({ ir }) },
      catalog,
    });
  const pinnedHash = installed['evidence:scoped-containment@1.0.0']?.hash;

  it('serves an imported contract the version pinned', async () => {
    const c = await source(pinnedIr(pinnedHash)).load(
      tx,
      'tnt_1',
      VERSION,
      'evidence:scoped-containment@1.0.0',
    );
    expect(c?.ref).toBe('evidence:scoped-containment@1.0.0');
  });

  it('fails closed when the installed package no longer hashes to the pinned contract', async () => {
    const error: unknown = await source(pinnedIr('sha256:changed'))
      .load(tx, 'tnt_1', VERSION, 'evidence:scoped-containment@1.0.0')
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DomainRejection);
    expect((error as DomainRejection).code).toBe('EVIDENCE_INVALID');
  });

  it('answers null for a contract the version does not declare', async () => {
    const c = await source(pinnedIr(pinnedHash)).load(
      tx,
      'tnt_1',
      VERSION,
      'evidence:quality-review@1.0.0',
    );
    expect(c).toBeNull();
  });
});
