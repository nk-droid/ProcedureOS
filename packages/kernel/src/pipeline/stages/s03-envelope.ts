import { CommandEnvelope } from '@procedureos/contracts';
import type { Sha256 } from '@procedureos/contracts';
import { requestHash } from '../../idempotency/request-hash.js';
import { fieldError, fieldErrorsFromZod } from '../field-errors.js';
import { stripClientIdentityFields } from '../identity-fields.js';
import { StageRejection, validationFailed } from '../rejection.js';
import type { AnyCommandDefinition, CommandRegistry } from '../registry.js';

export type ParsedEnvelope = {
  /** Identity fields stripped; `payload` is not yet validated (S4). */
  readonly envelope: CommandEnvelope;
  /** Paths of stripped identity fields, for the `security.client_identity_field` log. */
  readonly stripped: readonly string[];
  readonly requestHash: Sha256;
};

/** S3: the route names a registered command, else `NOT_FOUND`. */
export function resolveCommand(
  registry: Pick<CommandRegistry, 'get'>,
  routeName: string,
): AnyCommandDefinition {
  const definition = registry.get(routeName);
  if (definition === undefined) {
    throw new StageRejection('S3', 'NOT_FOUND', { reason: 'UNKNOWN_COMMAND' });
  }
  return definition;
}

/**
 * S3 (S02-DR-008, 013, 041): strips client identity fields, parses the strict envelope, checks the
 * envelope names the routed command and computes `request_hash`.
 */
export function parseEnvelope(definition: AnyCommandDefinition, body: unknown): ParsedEnvelope {
  const { envelope: candidate, stripped } = stripClientIdentityFields(body, {
    bodyKey: 'payload',
    allowList: definition.identityFieldAllowList,
  });
  const parsed = CommandEnvelope.safeParse(candidate);
  if (!parsed.success) {
    throw validationFailed('S3', fieldErrorsFromZod(parsed.error.issues, candidate));
  }
  const envelope = parsed.data;
  if (envelope.command !== definition.name) {
    throw validationFailed('S3', [fieldError(['command'], 'COMMAND_MISMATCH')]);
  }
  if (definition.requireExpected && (envelope.expected ?? []).length === 0) {
    throw validationFailed('S3', [fieldError(['expected'], 'REQUIRED')]);
  }
  return { envelope, stripped, requestHash: requestHash(envelope) };
}
