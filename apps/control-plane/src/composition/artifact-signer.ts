import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Secret } from '@procedureos/kernel';
import type { ArtifactSigner } from '../modules/procedure/index.js';

export type ArtifactHmacKey = { readonly kid: string; readonly key: Uint8Array };

/**
 * Signs release manifests with HMAC-SHA256 (D-08) and the key of `ARTIFACT_HMAC_KEY`, held by the
 * API process. It shows that this deployment published a release and that its manifest did not
 * change since. It does not prove that to a third party, who would need the key to check it; that
 * needs a KMS signer (S22).
 */
export function hmacArtifactSigner(secret: Secret<ArtifactHmacKey>): ArtifactSigner {
  const mac = (bytes: Uint8Array): Buffer =>
    createHmac('sha256', secret.reveal().key).update(bytes).digest();
  return {
    sign: (_ctx, bytes) =>
      Promise.resolve({ signature: mac(bytes).toString('base64'), keyId: secret.reveal().kid }),
    verify: (keyId, bytes, signature) => {
      const given = Buffer.from(signature, 'base64');
      const expected = mac(bytes);
      return Promise.resolve(
        keyId === secret.reveal().kid &&
          given.length === expected.length &&
          timingSafeEqual(given, expected),
      );
    },
    required: (environment) => environment !== 'development',
  };
}
