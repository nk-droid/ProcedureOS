import { ReleaseManifest, canonicalize, sha256Of } from '@procedureos/contracts';
import type { Environment, Sha256, TrustedContext } from '@procedureos/contracts';
import { DomainRejection } from '@procedureos/kernel';
import type { ArtifactSigner } from '../ports/artifact-signer.js';

/**
 * The release manifest and its hash (S09 design §5.6, T09-019; INV-02, S09-DR-032). The hash is
 * `sha256(JCS(manifest))` over the manifest in its normal form: arrays sorted by a total order, so
 * the same release hashes the same however its parts were collected. Pure apart from the signer
 * port, which the caller supplies.
 */

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const sorted = <T>(items: readonly T[], key: (item: T) => string): T[] =>
  [...items].sort((a, b) => byText(key(a), key(b)));

/** The manifest with every array in its normal order; the rest is untouched. */
export function normalizeManifest(manifest: ReleaseManifest): ReleaseManifest {
  return {
    ...manifest,
    dependencies: sorted(manifest.dependencies, (d) => `${d.kind}\u0000${d.key}`),
    sources: sorted(manifest.sources, (s) => `${s.sourceId}\u0000${s.snapshotId}`),
    tests: { ...manifest.tests, runIds: sorted(manifest.tests.runIds, (id) => id) },
    approvals: sorted(
      manifest.approvals,
      (a) => `${a.reviewerAccountId}\u0000${a.decidedAt}\u0000${a.independence}`,
    ),
    contributors: sorted(manifest.contributors, (id) => id),
  };
}

export type BuiltManifest = {
  readonly manifest: ReleaseManifest;
  /** `sha256(JCS(manifest))`, the `artifact_hash` column. */
  readonly artifactHash: Sha256;
};

/** Validates and normalizes `input`, then hashes it. Throws a `ZodError` on a malformed manifest. */
export function buildManifest(input: ReleaseManifest): BuiltManifest {
  const manifest = normalizeManifest(ReleaseManifest.parse(input));
  return { manifest, artifactHash: hashManifest(manifest) };
}

/** The hash of a manifest as stored: what the independent CLI and the integrity job recompute. */
export function hashManifest(manifest: unknown): Sha256 {
  return sha256Of(canonicalize(manifest));
}

export const SIGNER_TIMEOUT_MS = 2000;

export type SignedManifest =
  | {
      readonly signatureStatus: 'SIGNED';
      readonly signature: string;
      readonly signingKeyId: string;
    }
  | { readonly signatureStatus: 'UNSIGNED_NO_KEY' };

const unavailable = (reason: 'NO_KEY' | 'KMS_ERROR' | 'TIMEOUT') =>
  new DomainRejection('DEPENDENCY_UNAVAILABLE', { reason: `SIGNING_${reason}` });

/**
 * Signs the hash with the artifact signer (S09-AC-049). With no signer or no key, development
 * publishes `UNSIGNED_NO_KEY`; staging and production refuse with `DEPENDENCY_UNAVAILABLE`, as
 * they do on a signer error or a call that takes longer than two seconds. R1 passes no signer
 * (PRG-DEC-02), which is the same answer in development.
 */
export async function signManifest(
  ctx: TrustedContext,
  artifactHash: Sha256,
  signer: ArtifactSigner | undefined,
  environment: Environment,
  timeoutMs: number = SIGNER_TIMEOUT_MS,
): Promise<SignedManifest> {
  const required = signer?.required(environment) ?? environment !== 'development';
  if (signer === undefined) {
    if (required) throw unavailable('NO_KEY');
    return { signatureStatus: 'UNSIGNED_NO_KEY' };
  }
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<'TIMEOUT'>((resolve) => {
    timer = setTimeout(() => {
      resolve('TIMEOUT');
    }, timeoutMs);
  });
  try {
    const result = await Promise.race([
      signer.sign(ctx, new TextEncoder().encode(artifactHash)),
      timeout,
    ]);
    if (result === 'TIMEOUT') throw unavailable('TIMEOUT');
    if ('unavailable' in result) {
      if (result.unavailable === 'NO_KEY' && !required)
        return { signatureStatus: 'UNSIGNED_NO_KEY' };
      throw unavailable(result.unavailable);
    }
    return {
      signatureStatus: 'SIGNED',
      signature: result.signature,
      signingKeyId: result.keyId,
    };
  } catch (error) {
    if (error instanceof DomainRejection) throw error;
    throw unavailable('KMS_ERROR');
  } finally {
    clearTimeout(timer);
  }
}
