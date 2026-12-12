import type { FieldError, StandardFieldErrorCode } from '@procedureos/contracts';
import type { MessageId } from '../i18n/messages.js';

/**
 * `VALIDATION_FAILED` field errors (S02-DR-014) as messages next to the form fields they name.
 * The server's `message` is default English text; the UI shows its own message for the code.
 */

const FIELD_ERROR_MESSAGE_IDS = {
  REQUIRED: 'pos.validation.required',
  INVALID_TYPE: 'pos.validation.invalidType',
  INVALID_FORMAT: 'pos.validation.invalidFormat',
  TOO_SMALL: 'pos.validation.tooSmall',
  TOO_BIG: 'pos.validation.tooBig',
  UNRECOGNIZED_KEY: 'pos.validation.unrecognizedKey',
  INVALID_ENUM: 'pos.validation.invalidEnum',
  COMMAND_MISMATCH: 'pos.validation.commandMismatch',
  PAYLOAD_TOO_LARGE: 'pos.validation.payloadTooLarge',
  PROTOTYPE_POLLUTION: 'pos.validation.prototypePollution',
  CURSOR_INVALID: 'pos.validation.cursorInvalid',
  CURSOR_EXPIRED: 'pos.validation.cursorExpired',
  CURSOR_MISMATCH: 'pos.validation.cursorMismatch',
  STALE: 'pos.validation.stale',
  UNKNOWN_FLAG: 'pos.validation.unknownFlag',
} as const satisfies Record<StandardFieldErrorCode, MessageId>;

/** The message for a field error code; owner-specific `CUSTOM:*` codes get the generic one. */
export function fieldErrorMessageId(code: string): MessageId {
  return Object.hasOwn(FIELD_ERROR_MESSAGE_IDS, code)
    ? FIELD_ERROR_MESSAGE_IDS[code as StandardFieldErrorCode]
    : 'pos.validation.custom';
}

/**
 * The first error per field under `prefix` (e.g. `payload.patch.`), keyed by the field name that
 * follows it: `payload.patch.orgName` → `orgName`. Errors elsewhere are left to the summary. A
 * screen that knows an owner's `CUSTOM:*` codes passes `messageOf` to name them.
 */
export function fieldErrorsUnder(
  errors: readonly FieldError[],
  prefix: string,
  messageOf: (code: string) => MessageId = fieldErrorMessageId,
): Readonly<Partial<Record<string, MessageId>>> {
  const byField: Partial<Record<string, MessageId>> = {};
  for (const error of errors) {
    if (!error.path.startsWith(prefix)) continue;
    const field = /^[A-Za-z0-9_]+/.exec(error.path.slice(prefix.length))?.[0];
    if (field === undefined || byField[field] !== undefined) continue;
    byField[field] = messageOf(error.code);
  }
  return byField;
}
