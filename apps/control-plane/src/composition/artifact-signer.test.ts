import { Secret } from '@procedureos/kernel';
import { describe, expect, it } from 'vitest';
import type { TrustedContext } from '@procedureos/contracts';
import { hmacArtifactSigner } from './artifact-signer.js';

const ctx = {} as TrustedContext;
const bytes = (text: string) => new TextEncoder().encode(text);
const signerOf = (kid: string, fill: number) =>
  hmacArtifactSigner(new Secret({ kid, key: new Uint8Array(32).fill(fill) }));

async function sign(signer: ReturnType<typeof signerOf>, text: string) {
  const signed = await signer.sign(ctx, bytes(text));
  if ('unavailable' in signed) throw new Error(signed.unavailable);
  return signed;
}

describe('hmacArtifactSigner (D-08)', () => {
  it('signs with the key it names, and verifies its own signature', async () => {
    const signer = signerOf('host-1', 1);
    const { signature, keyId } = await sign(signer, 'sha256:aa');
    expect(keyId).toBe('host-1');
    expect(Buffer.from(signature, 'base64')).toHaveLength(32);
    await expect(signer.verify(keyId, bytes('sha256:aa'), signature)).resolves.toBe(true);
  });

  it('rejects changed content, another key, another key id and a malformed signature', async () => {
    const signer = signerOf('host-1', 1);
    const { signature } = await sign(signer, 'sha256:aa');
    await expect(signer.verify('host-1', bytes('sha256:ab'), signature)).resolves.toBe(false);
    await expect(signer.verify('host-2', bytes('sha256:aa'), signature)).resolves.toBe(false);
    await expect(signer.verify('host-1', bytes('sha256:aa'), 'c2hvcnQ=')).resolves.toBe(false);
    const other = await sign(signerOf('host-1', 2), 'sha256:aa');
    await expect(signer.verify('host-1', bytes('sha256:aa'), other.signature)).resolves.toBe(false);
  });

  it('is required everywhere but in development', () => {
    const signer = signerOf('host-1', 1);
    expect(signer.required('development')).toBe(false);
    expect(signer.required('staging')).toBe(true);
    expect(signer.required('production')).toBe(true);
  });
});
