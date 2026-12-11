import type { CommandEnvelope } from '@procedureos/contracts';
import type { z } from 'zod';
import { fieldErrorsFromZod } from '../field-errors.js';
import { validationFailed } from '../rejection.js';
import type { CommandDefinition, StrictPayload } from '../define-command.js';

/**
 * S4 (S02-DR-013/014): the payload against the command's strict schema. Field errors use paths
 * from the envelope root (`payload.…`), at most 50, and never echo submitted values.
 */
export function validatePayload<P extends StrictPayload>(
  definition: Pick<CommandDefinition<P>, 'payload'>,
  envelope: CommandEnvelope,
): z.output<P> {
  const parsed = definition.payload.safeParse(envelope.payload);
  if (!parsed.success) {
    throw validationFailed(
      'S4',
      fieldErrorsFromZod(parsed.error.issues, envelope.payload, ['payload']),
    );
  }
  return parsed.data;
}
