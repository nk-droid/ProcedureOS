import type { Environment, TrustedContext } from '@procedureos/contracts';

/**
 * Signs release manifests (proposed S02/S22 port). R1 signs with an HMAC key of the API process
 * (D-08), not KMS; without a signer a version is `UNSIGNED_NO_KEY`, allowed in development only.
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
