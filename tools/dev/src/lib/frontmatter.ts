import { parse } from 'yaml';

export type FrontMatterDoc = { data: unknown; body: string; bodyStartLine: number };

/** Parses `---` YAML front matter at the top of a Markdown document. */
export function parseFrontMatter(markdown: string): FrontMatterDoc | null {
  const normalized = markdown.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) return null;
  const end = normalized.indexOf('\n---', 4);
  if (end === -1) return null;
  const yamlText = normalized.slice(4, end);
  const after = normalized.indexOf('\n', end + 4);
  const body = after === -1 ? '' : normalized.slice(after + 1);
  return {
    data: parse(yamlText) as unknown,
    body,
    bodyStartLine: yamlText.split('\n').length + 3,
  };
}

/** Parses a GitHub-flavoured Markdown table that follows the given header row. */
export function parseTableAfterHeader(markdown: string, headerRow: string): string[][] | null {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  // Match by cell content so Prettier's column padding does not break the header check.
  const want = splitRow(headerRow).join('|');
  const idx = lines.findIndex((l) => l.trim().startsWith('|') && splitRow(l).join('|') === want);
  if (idx === -1) return null;
  const rows: string[][] = [];
  for (const line of lines.slice(idx + 2)) {
    if (!line.trim().startsWith('|')) break;
    rows.push(splitRow(line));
  }
  return rows;
}

export function splitRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let current = '';
  let inCode = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '`') inCode = !inCode;
    if (ch === '\\' && trimmed[i + 1] === '|') {
      current += '|';
      i++;
      continue;
    }
    if (ch === '|' && !inCode) {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch ?? '';
  }
  cells.push(current.trim());
  return cells;
}
