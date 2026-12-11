import { createHmac } from 'node:crypto';
import type { Principal } from '@procedureos/contracts';
import type { Secret } from '../config/secret.js';
import { unboundedPrincipalKey } from '../idempotency/principal-key.js';

/**
 * Pseudonyms for personal and installation identifiers in telemetry (S02-DR-121, S02-DR-103): the
 * one keyed hash the kernel uses wherever a log line, a span or `CommandRejected` names a
 * principal or an installation. Raw accountIds, installation IDs and cloud IDs never leave in
 * telemetry; the same identifier under the same `TELEMETRY_PSEUDONYM_SALT` always gives the same
 * pseudonym, so lines correlate without naming anyone. Rotating the salt breaks that continuity.
 */

/** Hex characters of a pseudonym: the first 64 bits of the HMAC. */
export const PSEUDONYM_HEX_LENGTH = 16;

/** HMAC-SHA-256 of `key` under the salt, first {@link PSEUDONYM_HEX_LENGTH} hex characters. */
function pseudonym(salt: Secret<Uint8Array>, key: string): string {
  return createHmac('sha256', salt.reveal())
    .update(key)
    .digest('hex')
    .slice(0, PSEUDONYM_HEX_LENGTH);
}

/**
 * `principalHash` of logs and `principalPseudonym` of `CommandRejected`: the pseudonym of the
 * principal's key (`USER:<accountId>`, `AGENT:<agent>:<accountId>`, `APP:<reason>`,
 * `SYSTEM_JOB:<jobKey>`), so an agent acting for a user is told apart from the user.
 */
export function principalHash(salt: Secret<Uint8Array>, principal: Principal): string {
  return pseudonym(salt, unboundedPrincipalKey(principal));
}

/** `installationHash` of logs: installation IDs are never logged raw (S02 design §8.1). */
export function installationHash(salt: Secret<Uint8Array>, installationId: string): string {
  return pseudonym(salt, `INSTALLATION:${installationId}`);
}

/** `cloudHash` of logs: cloud IDs are never logged raw (S02 design §8.1). */
export function cloudHash(salt: Secret<Uint8Array>, cloudId: string): string {
  return pseudonym(salt, `CLOUD:${cloudId}`);
}

/** The pseudonyms bound to one salt, for code that should not hold the salt itself. */
export type TelemetryPseudonyms = {
  principalHash(principal: Principal): string;
  installationHash(installationId: string): string;
  cloudHash(cloudId: string): string;
};

export function telemetryPseudonyms(salt: Secret<Uint8Array>): TelemetryPseudonyms {
  return Object.freeze({
    principalHash: (principal: Principal) => principalHash(salt, principal),
    installationHash: (installationId: string) => installationHash(salt, installationId),
    cloudHash: (cloudId: string) => cloudHash(salt, cloudId),
  });
}
