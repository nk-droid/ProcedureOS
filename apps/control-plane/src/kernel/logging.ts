import { createHash } from 'node:crypto';
import { pino } from 'pino';
import type { DestinationStream, Logger } from 'pino';

/**
 * Structured logging baseline (S01-DR-046; S02 owns the full redaction allow-list).
 * Messages are literal event names (`pos/log-literal-message`); raw tokens and raw accountIds
 * are never logged — accountIds are salted-SHA-256 hashed.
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

export function hashAccountId(salt: string, accountId: string): string {
  return createHash('sha256').update(`${salt}:${accountId}`).digest('hex');
}
