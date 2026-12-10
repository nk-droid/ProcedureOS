import { join } from 'node:path';
import { isMain, read, repoRoot } from './lib/fs.js';
import { parseFrontMatter } from './lib/frontmatter.js';

/**
 * `pnpm glossary:lint` (T01-022, S01-DR-056). Entries are `### Term` under `## <Letter>` sections,
 * sorted case-insensitively and unique, each with the mandatory fields in order.
 */
export const REQUIRED_FIELDS = ['Definition', 'Canonical identifier', 'Owner', 'SRS'] as const;
const ALL_FIELDS = [...REQUIRED_FIELDS, 'Not to be confused with'];

export type GlossaryReport = { errors: string[]; entries: number };

const sortKey = (term: string): string => term.replace(/^[^A-Za-z0-9]+/, '').toLowerCase();

export function lintGlossary(markdown: string, minEntries = 0): GlossaryReport {
  const errors: string[] = [];
  const doc = parseFrontMatter(markdown);
  if (doc === null) errors.push('missing front matter');
  const lines = (doc?.body ?? markdown).split('\n');
  let letter: string | null = null;
  let current: { term: string; line: number; fields: string[] } | null = null;
  const terms: string[] = [];
  const finish = (): void => {
    if (current === null) return;
    const missing = REQUIRED_FIELDS.filter((f) => !current?.fields.includes(f));
    if (missing.length > 0)
      errors.push(
        `"${current.term}" (line ${String(current.line)}): missing ${missing.join(', ')}`,
      );
    const order = current.fields.map((f) => ALL_FIELDS.indexOf(f));
    if (order.some((v, i) => i > 0 && v < (order[i - 1] ?? -1)))
      errors.push(`"${current.term}": fields out of order`);
    current = null;
  };
  lines.forEach((line, i) => {
    const section = /^## (.+)$/.exec(line);
    if (section?.[1] !== undefined) {
      finish();
      letter = section[1].trim();
      return;
    }
    const entry = /^### (.+)$/.exec(line);
    if (entry?.[1] !== undefined) {
      finish();
      const term = entry[1].trim();
      const first = sortKey(term).charAt(0).toUpperCase();
      if (letter === null || (letter.length === 1 && letter !== first)) {
        errors.push(
          `"${term}" is under section "${letter ?? '(none)'}" but starts with "${first}"`,
        );
      }
      terms.push(term);
      current = { term, line: i + 1, fields: [] };
      return;
    }
    const field = /^- \*\*(.+?):\*\* ?(.*)$/.exec(line);
    if (field?.[1] !== undefined && current !== null) {
      if (!ALL_FIELDS.includes(field[1]))
        errors.push(`"${current.term}": unknown field "${field[1]}"`);
      else if ((field[2] ?? '').trim() === '')
        errors.push(`"${current.term}": empty field "${field[1]}"`);
      current.fields.push(field[1]);
    }
  });
  finish();
  const keys = terms.map(sortKey);
  keys.forEach((k, i) => {
    if (i > 0 && k < (keys[i - 1] ?? ''))
      errors.push(`"${terms[i] ?? ''}" is not sorted (after "${terms[i - 1] ?? ''}")`);
    if (keys.indexOf(k) !== i) errors.push(`duplicate term "${terms[i] ?? ''}"`);
  });
  if (terms.length < minEntries)
    errors.push(`only ${String(terms.length)} entries; at least ${String(minEntries)} required`);
  return { errors, entries: terms.length };
}

function main(): number {
  const report = lintGlossary(read(join(repoRoot, 'docs/GLOSSARY.md')), 120);
  for (const e of report.errors) console.log(`ERROR docs/GLOSSARY.md: ${e}`);
  console.log(
    `glossary:lint: ${String(report.entries)} entries, ${String(report.errors.length)} error(s)`,
  );
  return report.errors.length > 0 ? 1 : 0;
}

if (isMain(import.meta.url)) process.exit(main());
