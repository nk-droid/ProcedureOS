import type { Environment, TrustedContext } from '@procedureos/contracts';

/**
 * Signs release manifests (proposed S02/S22 port). R1 publishes the hash only, no KMS signing
 * (PRG-DEC-02): without a signer a version is `UNSIGNED_NO_KEY`.
 */
export type ArtifactSigner = {
  sign(
    ctx: TrustedContext,
    bytes: Uint8Array,
  ): Promise<
    | { readonly signature: string; readonly keyId: string }
    | { readonly unavailable: 'NO_KEY' | 'KMS_ERROR' }
  >;
  verify(keyId: string, bytes: Uint8Array, signature: string): Promise<boolean>;
  /** `true` in staging and production. */
  required(environment: Environment): boolean;
};
