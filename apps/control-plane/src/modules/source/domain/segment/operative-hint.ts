import type { OperativeHint } from '@procedureos/contracts';

/**
 * Advisory operative hint (S04-DR-034): a deterministic English keyword classifier, matched
 * case-insensitively on whole words. Single-word keywords also match their -s/-d/-ed/-es/-ing
 * forms ("approves", "recorded"). A clause with a keyword is OPERATIVE; one too short to judge
 * (fewer than three words) is UNKNOWN; the rest are INFORMATIVE. Localized classifiers are R2.
 */
const KEYWORDS = [
  'shall',
  'must',
  'required',
  'is required to',
  'may not',
  'must not',
  'should',
  'ensure',
  'verify',
  'approve',
  'record',
  'retain',
  'before',
  'prior to',
  'within',
  'no later than',
];

const escape = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const OPERATIVE = new RegExp(
  `\\b(?:${KEYWORDS.map((k) =>
    k.includes(' ') ? k.split(' ').map(escape).join('\\s+') : `${escape(k)}(?:s|d|ed|es|ing)?`,
  ).join('|')})\\b`,
  'i',
);

const WORD = /[\p{L}\p{N}]+/gu;

export function operativeHint(text: string): OperativeHint {
  if (OPERATIVE.test(text)) return 'OPERATIVE';
  return (text.match(WORD)?.length ?? 0) < 3 ? 'UNKNOWN' : 'INFORMATIVE';
}
