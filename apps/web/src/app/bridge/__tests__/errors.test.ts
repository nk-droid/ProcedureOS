import { ERROR_CATALOG, ERROR_CODES, MESSAGES_EN } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { EN_MESSAGES, isMessageId } from '../../i18n/messages.js';
import {
  CLIENT_ERROR_CODES,
  ERROR_UI_RULES,
  MAX_AUTO_RETRY_AFTER_MS,
  PosError,
  codeMessageId,
  mapErrorToUiState,
  queryRetryDelay,
  shouldRetryQuery,
} from '../errors.js';
import type { ErrorUiRuleTable, PosErrorCode } from '../errors.js';

const error = (
  code: PosErrorCode,
  extra: Partial<ConstructorParameters<typeof PosError>[0]> = {},
) => new PosError({ code, message: code, retryable: true, correlationId: 'cor_X', ...extra });

const ALL_CODES: readonly PosErrorCode[] = [...ERROR_CODES, ...CLIENT_ERROR_CODES];

describe('error → UI state (S17-AC-004)', () => {
  it('maps every S00 §10 code and every client code', () => {
    expect(Object.keys(ERROR_UI_RULES).sort()).toEqual([...ALL_CODES].sort());
  });

  it('fails typecheck when a code has no mapping', () => {
    // @ts-expect-error a table without every code is not an ErrorUiRuleTable
    const partial: ErrorUiRuleTable = { VALIDATION_FAILED: ERROR_UI_RULES.VALIDATION_FAILED };
    expect(partial).toBeDefined();
  });

  it.each(ALL_CODES)('renders %s with UI message keys and the correlation ID', (code) => {
    const view = mapErrorToUiState(error(code), { operation: 'query' });
    expect(isMessageId(view.titleId)).toBe(true);
    expect(isMessageId(view.messageId)).toBe(true);
    expect(view.correlationId).toBe('cor_X');
  });

  it('has a UI message for every catalog key and every server default text', () => {
    const unknownCatalogKeys = ERROR_CODES.filter(
      (code) => !isMessageId(ERROR_CATALOG[code].messageKey),
    );
    expect(unknownCatalogKeys).toEqual([]);
    for (const code of ERROR_CODES) {
      expect(codeMessageId(code)).toBe(ERROR_CATALOG[code].messageKey);
    }
    const missingServerTexts = Object.keys(MESSAGES_EN).filter((key) => !(key in EN_MESSAGES));
    expect(missingServerTexts).toEqual([]);
  });

  it.each([
    ['VALIDATION_FAILED', 'FIELD_ERRORS'],
    ['UNAUTHENTICATED', 'SESSION_EXPIRED'],
    ['FORBIDDEN', 'PERMISSION_DENIED'],
    ['NOT_FOUND', 'NOT_AVAILABLE'],
    ['CONFLICT_STALE_REVISION', 'STALE'],
    ['DECISION_SUPERSEDED', 'STALE'],
    ['IDEMPOTENCY_KEY_REUSED', 'INTENT_CONFLICT'],
    ['HOLD_ACTIVE', 'BLOCKED'],
    ['SOD_VIOLATION', 'EXPLANATION'],
    ['EXTERNAL_RESULT_UNKNOWN', 'ACCEPTED_PENDING'],
    ['RATE_LIMITED', 'WAITING'],
    ['SOURCE_UNAVAILABLE', 'PARTIAL'],
    ['AI_UNAVAILABLE', 'MANUAL_PATH'],
    ['DEPENDENCY_UNAVAILABLE', 'ERROR'],
    ['NETWORK', 'ERROR'],
    ['TIMEOUT', 'ERROR'],
  ] as const)('maps %s to %s (design §7)', (code, state) => {
    expect(mapErrorToUiState(error(code), { operation: 'query' }).state).toBe(state);
  });

  it('renders FORBIDDEN on a resource read exactly like NOT_FOUND (INV-11)', () => {
    const forbidden = mapErrorToUiState(error('FORBIDDEN', { messageKey: 'pos.authz.noGrant' }), {
      operation: 'query',
      target: 'resource',
    });
    const missing = mapErrorToUiState(error('NOT_FOUND'), {
      operation: 'query',
      target: 'resource',
    });
    expect({ ...forbidden, refetchCapabilities: false }).toEqual(missing);
  });

  it('treats commands without an answer as outcome unknown (S17-DR-009)', () => {
    for (const code of ['TIMEOUT', 'NETWORK', 'BAD_RESPONSE'] as const) {
      expect(mapErrorToUiState(error(code), { operation: 'command' }).state).toBe(
        'OUTCOME_UNKNOWN',
      );
    }
    expect(mapErrorToUiState(error('TIMEOUT'), { operation: 'query' }).state).toBe('ERROR');
  });

  it('prefers the server message key and remediation the UI knows', () => {
    const view = mapErrorToUiState(
      error('DEPENDENCY_UNAVAILABLE', {
        messageKey: 'pos.error.timeout',
        remediation: { kind: 'WAIT', messageKey: 'pos.remediation.wait' },
      }),
      { operation: 'query' },
    );
    expect(view.messageId).toBe('pos.error.timeout');
    expect(view.remediationId).toBe('pos.remediation.wait');

    const unknownKeys = mapErrorToUiState(
      error('DEPENDENCY_UNAVAILABLE', {
        messageKey: 'pos.error.notInTheUi',
        remediation: { kind: 'WAIT', messageKey: 'pos.remediation.notInTheUi' },
      }),
      { operation: 'query' },
    );
    expect(unknownKeys.messageId).toBe('pos.error.dependencyUnavailable');
    expect(unknownKeys).not.toHaveProperty('remediationId');
  });

  it('asks for a capability refetch after FORBIDDEN, SOD_VIOLATION and DELEGATION_INVALID', () => {
    const refetching = ALL_CODES.filter(
      (code) => mapErrorToUiState(error(code), { operation: 'query' }).refetchCapabilities,
    );
    expect(refetching.sort()).toEqual(['DELEGATION_INVALID', 'FORBIDDEN', 'SOD_VIOLATION']);
  });
});

describe('query retry policy (S17-DR-008)', () => {
  it('retries retryable errors with an auto-retry rule at most twice', () => {
    const transient = error('DEPENDENCY_UNAVAILABLE');
    expect(shouldRetryQuery(0, transient)).toBe(true);
    expect(shouldRetryQuery(1, transient)).toBe(true);
    expect(shouldRetryQuery(2, transient)).toBe(false);
  });

  it('never retries non-retryable errors, non-auto codes or unknown failures', () => {
    expect(shouldRetryQuery(0, error('DEPENDENCY_UNAVAILABLE', { retryable: false }))).toBe(false);
    expect(shouldRetryQuery(0, error('CONFLICT_STALE_REVISION'))).toBe(false);
    expect(shouldRetryQuery(0, error('TIMEOUT'))).toBe(false);
    expect(shouldRetryQuery(0, new Error('bug'))).toBe(false);
  });

  it('waits instead of retrying when retryAfter exceeds 30 s (no retry storm)', () => {
    expect(shouldRetryQuery(0, error('RATE_LIMITED', { retryAfterMs: 5_000 }))).toBe(true);
    expect(
      shouldRetryQuery(0, error('RATE_LIMITED', { retryAfterMs: MAX_AUTO_RETRY_AFTER_MS + 1 })),
    ).toBe(false);
  });

  it('backs off 500 ms × 3^n with ±20 % jitter, honouring retryAfter', () => {
    const plain = error('INTERNAL_ERROR');
    expect(queryRetryDelay(0, plain, () => 0.5)).toBe(500);
    expect(queryRetryDelay(1, plain, () => 0.5)).toBe(1500);
    expect(queryRetryDelay(1, plain, () => 0)).toBe(1200);
    expect(queryRetryDelay(1, plain, () => 1)).toBe(1800);
    expect(queryRetryDelay(0, error('RATE_LIMITED', { retryAfterMs: 2000 }))).toBe(2000);
  });
});
