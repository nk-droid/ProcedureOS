import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { canonicalize } from './canonical-json.js';
import type { ParseResult } from './ids.js';

/**
 * Content hashes (S02-DR-116, T02-002): `sha256:<64 lowercase hex>`. Pure and browser/Forge-safe;
 * HMAC and constant-time comparison live in the kernel.
 */
export type Sha256 = `sha256:${string}` & { readonly __brand: 'Sha256' };

export const SHA256_PATTERN = /^sha256:[0-9a-f]{64}$/;

/** Hashes raw bytes, or a string as UTF-8. */
export function sha256Of(data: Uint8Array | string): Sha256 {
  const bytes = typeof data === 'string' ? utf8ToBytes(data) : data;
  return `sha256:${bytesToHex(sha256(bytes))}` as Sha256;
}

/** Hashes the RFC 8785 canonical form of `value`. Throws `CanonicalJsonError`. */
export function sha256Canonical(value: unknown): Sha256 {
  return sha256Of(canonicalize(value));
}

export function parseSha256(value: string): ParseResult<Sha256, 'MALFORMED'> {
  return SHA256_PATTERN.test(value)
    ? { ok: true, value: value as Sha256 }
    : { ok: false, reason: 'MALFORMED' };
}
