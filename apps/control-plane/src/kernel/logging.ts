import { createHmac } from 'node:crypto';
import type { Secret } from '@procedureos/kernel';
import { pino } from 'pino';
import type { DestinationStream, Logger } from 'pino';

/**
 * Structured logging baseline (S01-DR-046; S02 owns the full redaction allow-list).
 * Messages are literal event names (`pos/log-literal-message`); raw tokens and raw accountIds
 * are never logged; account IDs appear only as keyed pseudonyms.
 */
export function createLogger(
  options: { level: string; service?: string },
  destination?: DestinationStream,
): Logger {
  return pino(
    {
      level: options.level,
      base: { service: options.service ?? 'procedureos-control-plane' },
      timestamp: pino.stdTimeFunctions.isoTime,
      messageKey: 'event',
      redact: {
        paths: [
          'authorization',
          'headers.authorization',
          'req.headers.authorization',
          'token',
          '*.token',
          'accountId',
          '*.accountId',
        ],
        censor: '[REDACTED]',
      },
    },
    destination,
  );
}

/**
 * Keyed pseudonym for account IDs in logs (S02-DR-120): HMAC-SHA-256 with
 * `TELEMETRY_PSEUDONYM_SALT`, hex. Stable per salt, so log lines correlate without the raw ID.
 */
export function accountPseudonymizer(salt: Secret<Uint8Array>): (accountId: string) => string {
  return (accountId) => createHmac('sha256', salt.reveal()).update(accountId).digest('hex');
}
