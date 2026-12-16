import { sha256Canonical, type Sha256 } from '@procedureos/contracts';
import type { DependencyLockfile, IRHashes, ProcedureIR } from './ir.schema.js';

/**
 * IR hashes (design §5.3.9, S06-DR-056): SHA-256 over RFC 8785 JCS, `sha256:<hex>`.
 * `semanticHash` ignores labels, provenance and the compiler block, so a label-only edit keeps it;
 * `irHash` covers the whole IR except `hashes`.
 */

export const ARTIFACT_VERSION = '1' as const;

export type UnhashedIR = Omit<ProcedureIR, 'hashes'>;

export type ArtifactHashes = IRHashes & { readonly artifactHash: Sha256 };

export function semanticHash(ir: UnhashedIR): Sha256 {
  const semantic: Record<string, unknown> = { ...ir };
  for (const key of ['compiler', 'labels', 'provenance']) Reflect.deleteProperty(semantic, key);
  return sha256Canonical(semantic);
}

export function lockfileHash(lockfile: DependencyLockfile): Sha256 {
  return sha256Canonical(lockfile);
}

export function irHash(ir: UnhashedIR): Sha256 {
  return sha256Canonical(ir);
}

export function artifactHash(input: {
  readonly irHash: string;
  readonly sourceHash: string;
  readonly lockfileHash: string;
  readonly compilerVersion: string;
  readonly optionsHash: string;
}): Sha256 {
  return sha256Canonical({ artifactVersion: ARTIFACT_VERSION, ...input });
}

/** Seals an IR: computes its hash set and returns the IR with `hashes` filled in. */
export function sealIR(
  ir: UnhashedIR,
  sourceHash: string,
): { readonly ir: ProcedureIR; readonly hashes: ArtifactHashes } {
  const hashes: IRHashes = {
    sourceHash,
    semanticHash: semanticHash(ir),
    lockfileHash: lockfileHash(ir.dependencies),
    irHash: irHash(ir),
  };
  return {
    ir: { ...ir, hashes },
    hashes: {
      ...hashes,
      artifactHash: artifactHash({
        irHash: hashes.irHash,
        sourceHash,
        lockfileHash: hashes.lockfileHash,
        compilerVersion: ir.compiler.version,
        optionsHash: ir.compiler.optionsHash,
      }),
    },
  };
}

export type HashVerification =
  { readonly valid: true } | { readonly valid: false; readonly reason: string };

/**
 * Recomputes every hash of an IR and its lockfile and compares them with the recorded ones
 * (pure part of S06-DR-059; the MAC check belongs to the signer port).
 */
export function verifyArtifactHashes(artifact: {
  readonly ir: ProcedureIR;
  readonly lockfile: DependencyLockfile;
  readonly hashes: ArtifactHashes;
}): HashVerification {
  const { hashes: recorded, ...unhashed } = artifact.ir;
  const expected = sealIR(unhashed, recorded.sourceHash).hashes;
  const checks: [string, string, string][] = [
    ['irHash', expected.irHash, artifact.hashes.irHash],
    ['irHash (embedded)', expected.irHash, recorded.irHash],
    ['semanticHash', expected.semanticHash, recorded.semanticHash],
    ['lockfileHash', lockfileHash(artifact.lockfile), artifact.hashes.lockfileHash],
    ['lockfileHash (embedded)', expected.lockfileHash, artifact.hashes.lockfileHash],
    ['sourceHash', recorded.sourceHash, artifact.hashes.sourceHash],
    ['artifactHash', expected.artifactHash, artifact.hashes.artifactHash],
  ];
  for (const [name, want, got] of checks) {
    if (want !== got) return { valid: false, reason: `${name} mismatch` };
  }
  return { valid: true };
}
