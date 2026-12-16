import type { ExplainedFact, PermissionFilteredExplanation } from '@procedureos/contracts';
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

const lastSegment = (path: string): string => path.slice(path.lastIndexOf('.') + 1);

const scalar = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== ''
    ? value
    : typeof value === 'number'
      ? String(value)
      : undefined;

/**
 * The scope the run was started for, read from the facts of its decision trace: a dimension is
 * shown only when a known fact carries it. The run view itself carries only the scope version ID,
 * so nothing is guessed (a missing dimension reads as missing, never as a wildcard).
 */
export function scopeValues(explanation: PermissionFilteredExplanation | undefined): ScopeValues {
  const out: Record<string, string> = {};
  const names = new Set(SCOPE_DIMENSIONS.map((d) => d.name));
  const facts: readonly ExplainedFact[] = explanation?.chains.flatMap((c) => c.facts) ?? [];
  for (const fact of facts) {
    const name = lastSegment(fact.path);
    if (!names.has(name) || fact.state !== 'known' || out[name] !== undefined) continue;
    const value = scalar(fact.value);
    if (value !== undefined) out[name] = value;
  }
  return out;
}

/** Between a label and its value; kept out of JSX literals. */
export const LABEL_SEP = ': ';
