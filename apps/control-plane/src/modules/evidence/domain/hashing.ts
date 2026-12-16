import { sha256Canonical } from '@procedureos/contracts';
import type { Sha256 } from '@procedureos/contracts';

/**
 * Content hash of a submission (D-08): canonical JSON of the evidence type and its content, so the
 * same content always hashes the same, whatever the key order or the submitter.
 */
export function evidenceContentHash(content: {
  readonly type: string;
  readonly statement?: string;
  readonly fields?: Readonly<Record<string, unknown>>;
}): Sha256 {
  return sha256Canonical({
    type: content.type,
    ...(content.statement === undefined ? {} : { statement: content.statement }),
    fields: content.fields ?? {},
  });
}
