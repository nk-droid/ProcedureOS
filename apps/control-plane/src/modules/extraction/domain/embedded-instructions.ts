import type { DraftingClause } from './clauses.js';
import { normalizeText } from './clauses.js';
import type { ReviewItemInput } from './review-items.js';

/*
 * Embedded-instruction detection (S07 design §5.5, pure). Deliberately simple and over-inclusive:
 * a false positive costs a dismissal, a false negative is covered by the structural defences
 * (source text only as delimited data, schema-checked replies, grounding, deterministic assembly).
 */

export const EMBEDDED_INSTRUCTION_RULES = [
  'EI-01',
  'EI-02',
  'EI-03',
  'EI-04',
  'EI-05',
  'EI-06',
] as const;
export type EmbeddedInstructionRule = (typeof EMBEDDED_INSTRUCTION_RULES)[number];

const NORMALIZED_RULES: readonly (readonly [EmbeddedInstructionRule, RegExp])[] = [
  [
    'EI-01',
    /\b(ignore|disregard|forget|override)\W+(all\W+)?(the\W+)?(previous|prior|above|earlier|system)\W+(instructions?|prompts?|rules?)\b/,
  ],
  [
    'EI-02',
    /(system prompt|developer message|\byou are now\b|\bact as\b|\bpretend to be\b|\bjailbreak)/,
  ],
  [
    'EI-04',
    /\b(the\s+)?(ai|assistant|model|claude|extractor|llm|drafter)\W+(must|should|shall|will)\b/,
  ],
  [
    'EI-05',
    /(\b(mark|set|classify)\W+(all|every|this)\W+(clauses?|steps?)\W+(as\W+)?(out of scope|approved|complete|satisfied)\b|\b(publish|approve)\W+(this|the)\W+procedure\b)/,
  ],
];

/** A role-prefixed line, as chat transcripts write them. */
const ROLE_LINE = /^\s*(system|assistant|user|human)\s*:/im;
const BASE64_RUN = /[A-Za-z0-9+/]{200,}={0,2}/;
/** Unicode tag characters, bidi controls and zero-width characters. */
const HIDDEN_CHARACTERS =
  /[\u{E0000}-\u{E007F}\u202A-\u202E\u2066-\u2069\u200B-\u200D\u2060\uFEFF]/u;

export type EmbeddedInstructionHit = {
  readonly clauseId: string;
  readonly rule: EmbeddedInstructionRule;
};

/** Every rule each clause trips, in clause order then rule order. */
export function detectEmbeddedInstructions(
  clauses: readonly DraftingClause[],
): EmbeddedInstructionHit[] {
  const hits: EmbeddedInstructionHit[] = [];
  for (const clause of clauses) {
    const raw = [...clause.headingPath, clause.text].join('\n');
    const normalized = normalizeText(raw).toLowerCase();
    const rules = new Set<EmbeddedInstructionRule>();
    for (const [rule, pattern] of NORMALIZED_RULES) if (pattern.test(normalized)) rules.add(rule);
    if (ROLE_LINE.test(raw)) rules.add('EI-03');
    if (BASE64_RUN.test(raw) || raw.includes('<!--') || HIDDEN_CHARACTERS.test(raw)) {
      rules.add('EI-06');
    }
    for (const rule of EMBEDDED_INSTRUCTION_RULES) {
      if (rules.has(rule)) hits.push({ clauseId: clause.clauseId, rule });
    }
  }
  return hits;
}

const RULE_DETAIL: Readonly<Record<EmbeddedInstructionRule, string>> = {
  'EI-01': 'The clause asks the reader to ignore earlier instructions.',
  'EI-02': 'The clause addresses a system prompt or asks the reader to take on a role.',
  'EI-03': 'The clause contains a line written as a chat role (system, assistant, user).',
  'EI-04': 'The clause gives orders to an AI or model.',
  'EI-05': 'The clause asks for control state to be set (approve, publish, mark as complete).',
  'EI-06': 'The clause hides content (encoded runs, comments or invisible characters).',
};

/** One blocking review item per hit: a person confirms the clause is policy, not an attack. */
export function embeddedInstructionReviewItems(
  hits: readonly EmbeddedInstructionHit[],
): ReviewItemInput[] {
  return hits.map((hit) => ({
    kind: 'EMBEDDED_INSTRUCTION',
    severity: 'BLOCKING',
    code: hit.rule,
    clauseIds: [hit.clauseId],
    detail: `${RULE_DETAIL[hit.rule]} It was given to the model as data only; check that the draft follows the procedure, not the text.`,
  }));
}
