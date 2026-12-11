import { sha256Canonical } from '@procedureos/contracts';
import type { ExpectedRevision, Sha256 } from '@procedureos/contracts';

export type RequestHashInput = {
  readonly command: string;
  readonly schemaVersion: string;
  readonly expected?: readonly ExpectedRevision[] | undefined;
  /** The payload after identity-field stripping. */
  readonly payload: unknown;
};

/** Orders `expected` entries by `(aggregate, id)`: the hash order and the S11 lock order. */
export const compareExpected = (
  a: Pick<ExpectedRevision, 'aggregate' | 'id'>,
  b: Pick<ExpectedRevision, 'aggregate' | 'id'>,
): number => {
  if (a.aggregate !== b.aggregate) return a.aggregate < b.aggregate ? -1 : 1;
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return 0;
};

/**
 * `request_hash` (S02-DR-041): SHA-256 of the RFC 8785 canonical form of the command name, schema
 * version, `expected` sorted by `(aggregate, id)` and the stripped payload. A missing `expected`
 * hashes like an empty one, and key order never matters.
 */
export function requestHash(input: RequestHashInput): Sha256 {
  return sha256Canonical({
    command: input.command,
    schemaVersion: input.schemaVersion,
    expected: [...(input.expected ?? [])].sort(compareExpected),
    payload: input.payload,
  });
}
