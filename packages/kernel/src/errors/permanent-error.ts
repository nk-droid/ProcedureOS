/** `UPPER_SNAKE` reason codes, e.g. `CONNECTION_REVOKED`. */
export const PERMANENT_ERROR_CODE = /^[A-Z][A-Z0-9_]{1,63}$/;

/**
 * A job failure that retrying cannot fix (S02-DR-087): the task wrapper dead-letters the job at
 * once instead of scheduling another attempt. Never surfaced over HTTP (S02 design §4.5).
 * `code` is stored on the dead-letter item as `PERMANENT:<code>`; `message` is for logs only.
 */
export class PermanentError extends Error {
  readonly code: string;

  constructor(code: string, message: string, options?: { cause?: unknown }) {
    super(message, options);
    if (!PERMANENT_ERROR_CODE.test(code)) {
      throw new TypeError('PermanentError code must be UPPER_SNAKE (2 to 64 characters)');
    }
    this.name = 'PermanentError';
    this.code = code;
  }
}
