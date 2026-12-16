import type { ExecutionScopeDimensions } from '@procedureos/contracts';
import type { MessageId } from '../../app/i18n/messages.js';

/** The scope dimensions of a qualification run, in the order the chip shows them. */
export const SCOPE_DIMENSIONS: readonly { name: string; label: MessageId }[] = [
  { name: 'supplierId', label: 'pos.execution.start.supplier' },
  { name: 'supplierSiteId', label: 'pos.execution.start.site' },
  { name: 'receivingPlantId', label: 'pos.execution.start.plant' },
  { name: 'componentId', label: 'pos.execution.start.component' },
  { name: 'componentRevision', label: 'pos.execution.start.revision' },
];

export type ScopeValues = Readonly<Record<string, string>>;

/**
 * The scope the run was started for, read from the run's `scopeDimensions` (the context snapshot's
 * resolved dimensions). A dimension is shown only when the view carries it, so nothing is guessed
 * (a missing dimension reads as missing, never as a wildcard).
 */
export function scopeValues(dimensions: ExecutionScopeDimensions | undefined): ScopeValues {
  const out: Record<string, string> = {};
  for (const { name } of SCOPE_DIMENSIONS) {
    const value = dimensions?.[name as keyof ExecutionScopeDimensions];
    if (typeof value === 'string' && value !== '') out[name] = value;
  }
  return out;
}

/** Between a label and its value; kept out of JSX literals. */
export const LABEL_SEP = ': ';
