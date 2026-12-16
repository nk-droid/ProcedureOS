import { createHash } from 'node:crypto';
import { ReleaseManifest } from '@procedureos/contracts';
import type { Environment, TrustedContext } from '@procedureos/contracts';
import { DomainRejection } from '@procedureos/kernel';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { ArtifactSigner } from '../ports/artifact-signer.js';
import { buildManifest, hashManifest, normalizeManifest, signManifest } from './manifest.js';

/** S09-AC-013 and S09-AC-049 (procedure/manifest). */
const H = (n: number) => `sha256:${String(n).repeat(64)}`;
const ULID = (n: number) => '0'.repeat(25) + ('0123456789ABCDEFGHJKMNPQRSTV'[n % 28] ?? '0');
const ACCOUNT = (n: number) => '557058:account-' + String(1000 + n);

const base = {
  manifestVersion: '1',
  tenantId: `tnt_${ULID(1)}`,
  procedureId: `prc_${ULID(2)}`,
  procedureKey: 'supplier.qualification',
  versionId: `pv_${ULID(3)}`,
  semver: '1.2.0',
  pdl: { schemaVersion: '1.0', hash: H(1) },
  ir: {
    compilationId: `cmp_${ULID(4)}`,
    hash: H(2),
    irSchemaVersion: '1',
    compilerVersion: '1.0.0',
    optionsHash: H(3),
  },
  dependencies: [
    { kind: 'POLICY', key: 'b', version: '1.0.0', hash: H(4) },
    { kind: 'POLICY', key: 'a' },
    { kind: 'FORM', key: 'z' },
  ],
  sources: [
    { sourceId: `src_${ULID(5)}`, snapshotId: `snp_${ULID(6)}`, mappingHash: H(5) },
    { sourceId: `src_${ULID(5)}`, snapshotId: `snp_${ULID(7)}`, mappingHash: H(6) },
    { sourceId: `src_${ULID(8)}`, snapshotId: `snp_${ULID(9)}`, mappingHash: H(7) },
  ],
  coverageLedger: {
    digest: H(8),
    unresolvedMaterial: 0,
    counts: { COVERED: 3, NOT_APPLICABLE: 1 },
  },
  tests: {
    definitionsHash: H(9),
    runIds: [`trn_${ULID(10)}`, `trn_${ULID(11)}`, `trn_${ULID(12)}`],
    resultsHash: H(1),
    coverage: { node: 0, branch: 0 },
    policy: { requireAllPass: false, minimumTests: 0, requiredFixtureClasses: [] },
  },
  approvals: [
    {
      reviewerAccountId: ACCOUNT(2),
      outcome: 'APPROVE',
      independence: 'INDEPENDENT',
      decidedAt: '2026-12-16T11:00:00.000Z',
    },
    {
      reviewerAccountId: ACCOUNT(1),
      outcome: 'APPROVE',
      independence: 'INDEPENDENT',
      decidedAt: '2026-12-16T11:05:00.000Z',
    },
  ],
  contributors: [ACCOUNT(5), ACCOUNT(3), ACCOUNT(4)],
  submittedBy: ACCOUNT(5),
  publishedBy: ACCOUNT(6),
  publishedAt: '2026-12-16T12:00:00.000Z',
  effectivity: {
    effectiveFrom: '2026-12-16T12:00:00.000Z',
    applicability: { kind: 'ALL_SCOPES' },
    applicabilityHash: H(2),
  },
  releaseNotesHash: H(3),
  candidateHash: H(4),
  dataOrigin: 'LIVE',
} as unknown as ReleaseManifest;

const shuffle = <T>(items: readonly T[], order: readonly number[]): T[] =>
  items
    .map((item, i) => [item, order[i % order.length] ?? 0, i] as const)
    .sort((a, b) => a[1] - b[1] || a[2] - b[2])
    .map(([item]) => item);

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

const ctx = {} as TrustedContext;

describe('buildManifest', () => {
  it('accepts the sample as a valid ReleaseManifest', () => {
    expect(() => ReleaseManifest.parse(base)).not.toThrow();
  });

  it('hashes the same for any permutation of its arrays', () => {
    const expected = buildManifest(base).artifactHash;
    const order = fc.array(fc.integer({ min: 0, max: 9 }), { minLength: 1, maxLength: 6 });
    fc.assert(
      fc.property(order, order, order, order, order, (a, b, c, d, e) => {
        const permuted = {
          ...base,
          dependencies: shuffle(base.dependencies, a),
          sources: shuffle(base.sources, b),
          approvals: shuffle(base.approvals, c),
          contributors: shuffle(base.contributors, d),
          tests: { ...base.tests, runIds: shuffle(base.tests.runIds, e) },
        };
        expect(buildManifest(permuted).artifactHash).toBe(expected);
      }),
    );
  });

  it('is idempotent: normalizing a built manifest changes nothing', () => {
    const built = buildManifest(base);
    expect(normalizeManifest(built.manifest)).toEqual(built.manifest);
    expect(hashManifest(built.manifest)).toBe(built.artifactHash);
  });

  it('matches an independent recomputation of sha256(JCS(manifest)) (S09-AC-013)', () => {
    const { manifest, artifactHash } = buildManifest(base);
    const stored: unknown = structuredClone(manifest);
    const digest = createHash('sha256').update(jcs(stored), 'utf8').digest('hex');
    expect(artifactHash).toBe(`sha256:${digest}`);
    expect(hashManifest(stored)).toBe(artifactHash);
  });

  it('changes the hash when any content changes', () => {
    const original = buildManifest(base).artifactHash;
    expect(buildManifest({ ...base, publishedBy: ACCOUNT(7) }).artifactHash).not.toBe(original);
    expect(buildManifest({ ...base, contributors: [ACCOUNT(5)] }).artifactHash).not.toBe(original);
  });

  it('refuses a manifest with unresolved material or unknown keys', () => {
    expect(() =>
      buildManifest({
        ...base,
        coverageLedger: { ...base.coverageLedger, unresolvedMaterial: 1 },
      } as unknown as ReleaseManifest),
    ).toThrow();
    expect(() => buildManifest({ ...base, extra: 1 } as unknown as ReleaseManifest)).toThrow();
  });
});

describe('signManifest (S09-AC-049)', () => {
  const hash = buildManifest(base).artifactHash;
  const signerOf = (
    sign: ArtifactSigner['sign'],
    required: (environment: Environment) => boolean = (e) => e !== 'development',
  ): ArtifactSigner => ({ sign, required, verify: () => Promise.resolve(true) });
  const code = async (promise: Promise<unknown>) => {
    const error: unknown = await promise.then(
      () => undefined,
      (e: unknown) => e,
    );
    return error instanceof DomainRejection ? error : undefined;
  };

  it('publishes UNSIGNED_NO_KEY in development without a signer', async () => {
    await expect(signManifest(ctx, hash, undefined, 'development')).resolves.toEqual({
      signatureStatus: 'UNSIGNED_NO_KEY',
    });
    const noKey = signerOf(() => Promise.resolve({ unavailable: 'NO_KEY' as const }));
    await expect(signManifest(ctx, hash, noKey, 'development')).resolves.toEqual({
      signatureStatus: 'UNSIGNED_NO_KEY',
    });
  });

  it.each(['staging', 'production'] as const)(
    'fails with DEPENDENCY_UNAVAILABLE in %s without a key',
    async (environment) => {
      expect((await code(signManifest(ctx, hash, undefined, environment)))?.code).toBe(
        'DEPENDENCY_UNAVAILABLE',
      );
      const noKey = signerOf(() => Promise.resolve({ unavailable: 'NO_KEY' as const }));
      expect((await code(signManifest(ctx, hash, noKey, environment)))?.code).toBe(
        'DEPENDENCY_UNAVAILABLE',
      );
    },
  );

  it('signs the hash when the signer has a key', async () => {
    const seen: string[] = [];
    const signer = signerOf((_ctx, bytes) => {
      seen.push(new TextDecoder().decode(bytes));
      return Promise.resolve({ signature: 'sig', keyId: 'key-1' });
    });
    await expect(signManifest(ctx, hash, signer, 'production')).resolves.toEqual({
      signatureStatus: 'SIGNED',
      signature: 'sig',
      signingKeyId: 'key-1',
    });
    expect(seen).toEqual([hash]);
  });

  it('maps a signer timeout and a signer error to DEPENDENCY_UNAVAILABLE', async () => {
    const slow = signerOf(() => new Promise(() => undefined));
    expect((await code(signManifest(ctx, hash, slow, 'production', 20)))?.code).toBe(
      'DEPENDENCY_UNAVAILABLE',
    );
    const broken = signerOf(() => Promise.reject(new Error('kms down')));
    expect((await code(signManifest(ctx, hash, broken, 'development')))?.code).toBe(
      'DEPENDENCY_UNAVAILABLE',
    );
  });
});
