/*
 * The source as the drafter sees it (pure): clauses of one snapshot with local refs (`c001`), the
 * delimited data block the model reads them in, and the text normalization grounding compares
 * quotes with (S07 design §5.4).
 */

/** One clause of a snapshot, as the source module stores it. */
export type DraftingClause = {
  /** `cls_…` */
  readonly clauseId: string;
  readonly seq: number;
  /** S04 anchor, e.g. `id:SQ-3.1`; provenance cites `source-clause:<anchor>`. */
  readonly anchor: string;
  /** The clause ID written in the source (`SQ-3.1`), when there is one. */
  readonly label: string | null;
  readonly headingPath: readonly string[];
  readonly text: string;
  readonly operative: 'OPERATIVE' | 'INFORMATIVE' | 'UNKNOWN';
};

/** A clause with the local ref the prompt names it by. */
export type RefClause = DraftingClause & { readonly ref: string };

/** `c001`, `c002`, … in snapshot order; four digits past 999. */
export function withLocalRefs(clauses: readonly DraftingClause[]): RefClause[] {
  const width = clauses.length > 999 ? 4 : 3;
  return [...clauses]
    .sort((a, b) => a.seq - b.seq)
    .map((clause, index) => ({ ...clause, ref: `c${String(index + 1).padStart(width, '0')}` }));
}

const TYPOGRAPHY: readonly (readonly [RegExp, string])[] = [
  [/[\u2018\u2019\u201A\u201B\u2032]/g, "'"],
  [/[\u201C\u201D\u201E\u201F\u2033]/g, '"'],
  [/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g, '-'],
  [/[\u00A0\u2007\u202F]/g, ' '],
  [/\u2026/g, '...'],
];

/**
 * NFC, typography mapped to ASCII, whitespace runs collapsed to one space, trimmed. Letters and
 * digits never change, so a quote that matches says what the source says.
 */
export function normalizeText(text: string): string {
  let out = text.normalize('NFC');
  for (const [pattern, replacement] of TYPOGRAPHY) out = out.replace(pattern, replacement);
  return out.replace(/\s+/g, ' ').trim();
}

/**
 * Source text cannot close the data block: the bracket characters of the delimiters are replaced
 * wherever they occur in clause text (the token is random as well).
 */
function neutralized(text: string): string {
  return text.replace(/[⟦⟧]/g, (c) => (c === '⟦' ? '[' : ']'));
}

/** The delimiters of one run's data block. */
export function blockDelimiters(boundary: string): {
  readonly open: string;
  readonly close: string;
} {
  return { open: `⟦DOC:${boundary}⟧`, close: `⟦/DOC:${boundary}⟧` };
}

/**
 * The source as data (S07 §5.7): each clause as `[ref] label | heading path` and its text,
 * between delimiters carrying the run's random boundary token.
 */
export function renderSourceBlock(clauses: readonly RefClause[], boundary: string): string {
  const { open, close } = blockDelimiters(boundary);
  const lines = [open];
  for (const clause of clauses) {
    const heading = clause.headingPath.map(neutralized).join(' > ');
    const label = clause.label === null ? '' : ` ${neutralized(clause.label)}`;
    lines.push(`[${clause.ref}]${label}${heading === '' ? '' : ` | ${heading}`}`);
    lines.push(neutralized(clause.text));
    lines.push('');
  }
  lines.push(close);
  return lines.join('\n');
}
