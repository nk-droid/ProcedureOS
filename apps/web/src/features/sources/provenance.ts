/*
 * Clause provenance from the compiled IR (T08-030, CMP-012): the IR's `provenance[]` has one entry
 * per element that cites source clauses. Inverted here, it answers "which rule, evidence
 * requirement and role cite this clause". Read defensively: the IR is a record the compiler owns,
 * and an entry that does not have the expected shape is skipped, never guessed at.
 */

export const CITATION_KINDS = ['rule', 'obligation', 'evidence', 'role'] as const;
export type CitationKind = (typeof CITATION_KINDS)[number] | 'other';

/** What a cited element is, in the words of the chip: the IR kind, else the pointer's root. */
export type CitationElement =
  | (typeof CITATION_KINDS)[number]
  | 'policy'
  | 'contextRequirement'
  | 'contextFact'
  | 'scope'
  | 'decisionRules'
  | 'step';

const POINTER_ROOTS: Readonly<Record<string, CitationElement>> = {
  roles: 'role',
  policies: 'policy',
  obligations: 'obligation',
  contextContract: 'contextRequirement',
  contextFacts: 'contextFact',
  qualificationScope: 'scope',
  decisionRules: 'decisionRules',
};

/** The element kind of a citation; a bare id that is not a rule or obligation is a step. */
export function elementOf(citation: Pick<Citation, 'kind' | 'id' | 'pointer'>): CitationElement {
  if (citation.kind !== 'other') return citation.kind;
  const root = (citation.pointer !== '' ? citation.pointer : citation.id)
    .split('/')
    .find((part) => part !== '');
  return (root === undefined ? undefined : POINTER_ROOTS[root]) ?? 'step';
}

/** The last segment of a pointer-like id: `/roles/complianceReviewer` is `complianceReviewer`. */
export function elementKey(citation: Pick<Citation, 'id'>): string {
  return (
    citation.id
      .split('/')
      .filter((part) => part !== '')
      .at(-1) ?? citation.id
  );
}

export type Citation = {
  readonly kind: CitationKind;
  readonly id: string;
  /** JSON Pointer of the element in the PDL document. */
  readonly pointer: string;
  /** A display label the IR carries for the element, when it has one. */
  readonly label: string | null;
  readonly grounding: string;
  readonly snapshotId: string | null;
};

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function kindOf(value: unknown): CitationKind {
  return (CITATION_KINDS as readonly unknown[]).includes(value) ? (value as CitationKind) : 'other';
}

function labelOf(target: Readonly<Record<string, unknown>>): string | null {
  for (const key of ['label', 'name', 'title']) {
    const value = target[key];
    if (typeof value === 'string' && value.trim() !== '') return value.trim();
  }
  return null;
}

/** Citations by clause anchor (`id:SQ-4.5`), in IR order. */
export function citationsByAnchor(ir: Readonly<Record<string, unknown>>): Map<string, Citation[]> {
  const result = new Map<string, Citation[]>();
  const entries = ir['provenance'];
  if (!Array.isArray(entries)) return result;
  for (const entry of entries as unknown[]) {
    if (!isRecord(entry) || !isRecord(entry['target']) || !Array.isArray(entry['clauses']))
      continue;
    const target = entry['target'];
    const id = target['id'];
    if (typeof id !== 'string') continue;
    for (const clause of entry['clauses'] as unknown[]) {
      if (!isRecord(clause) || typeof clause['anchor'] !== 'string') continue;
      const list = result.get(clause['anchor']) ?? [];
      list.push({
        kind: kindOf(target['kind']),
        id,
        pointer: typeof target['pointer'] === 'string' ? target['pointer'] : '',
        label: labelOf(target),
        grounding: typeof entry['grounding'] === 'string' ? entry['grounding'] : 'AUTHOR',
        snapshotId: typeof clause['snapshotId'] === 'string' ? clause['snapshotId'] : null,
      });
      result.set(clause['anchor'], list);
    }
  }
  return result;
}

/** The citations of a clause grouped by kind, in the order rule, obligation, evidence, role, other. */
export function groupByKind(citations: readonly Citation[]): [CitationKind, Citation[]][] {
  const order: readonly CitationKind[] = [...CITATION_KINDS, 'other'];
  return order
    .map((kind): [CitationKind, Citation[]] => [kind, citations.filter((c) => c.kind === kind)])
    .filter(([, list]) => list.length > 0);
}
