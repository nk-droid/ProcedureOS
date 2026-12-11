import { GatewayError } from '../errors/gateway-error.js';
import { CONFLUENCE_ID_PATTERN, SPACE_KEY_PATTERN } from './endpoints.js';

/**
 * Identifier checks for Confluence path and query parameters (S15-DR-019). Anything that fails is
 * `VALIDATION_FAILED` and never reaches the transport.
 */

export function isConfluenceId(value: unknown): value is string {
  return typeof value === 'string' && CONFLUENCE_ID_PATTERN.test(value);
}

export function isSpaceKey(value: unknown): value is string {
  return typeof value === 'string' && SPACE_KEY_PATTERN.test(value);
}

/** A page, space or content ID, URI-encoded for a path segment. */
export function confluenceIdParam(value: unknown): string {
  if (!isConfluenceId(value)) throw new GatewayError('VALIDATION_FAILED');
  return encodeURIComponent(value);
}

export function spaceKeyParam(value: unknown): string {
  if (!isSpaceKey(value)) throw new GatewayError('VALIDATION_FAILED');
  return value;
}

/** A published version number: a positive safe integer. */
export function versionParam(value: unknown): string {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new GatewayError('VALIDATION_FAILED');
  }
  return String(value);
}
