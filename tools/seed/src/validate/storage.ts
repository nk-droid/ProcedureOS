/**
 * Reads the Confluence storage-format (XHTML) SOP fixtures the way the S04 segmenter will see
 * them, so the content can be checked before T04-005/T04-006 land. This is a proxy for those
 * rules, not a second implementation: it covers only the elements the Northstar pages use.
 */

/** S04-DR-030 default clause-ID pattern (RE2 syntax is also valid JavaScript here). */
export const S04_DEFAULT_CLAUSE_ID =
  /^(?:[A-Z][A-Z0-9]{1,9}-\d+(?:\.\d+){0,5}[a-z]?|\d+(?:\.\d+){1,5}[a-z]?)(?=[\s:.)\-–]|$)/;

/** S04-DR-034 operative keywords. */
export const OPERATIVE_KEYWORDS = [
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
] as const;

export type StorageBlock = {
  kind: 'HEADING' | 'PARAGRAPH' | 'LIST_ITEM' | 'TABLE_ROW';
  level: number | null;
  text: string;
  /** Explicit clause ID when the S04 default pattern matches the start of the text. */
  explicitId: string | null;
};

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** S04-DR-021 normalization of block text. */
export function normalizeText(html: string): string {
  return html
    .replace(/<ac:parameter\b[^>]*>[\s\S]*?<\/ac:parameter>/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) =>
      e.startsWith('#x') || e.startsWith('#X')
        ? String.fromCodePoint(parseInt(e.slice(2), 16))
        : e.startsWith('#')
          ? String.fromCodePoint(parseInt(e.slice(1), 10))
          : (ENTITIES[e] ?? m),
    )
    .normalize('NFC')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Blocks in document order (headings, paragraphs, list items, table rows by first cell). */
export function storageBlocks(xml: string): StorageBlock[] {
  const blocks: StorageBlock[] = [];
  for (const m of xml.matchAll(/<(h[1-6]|p|li|tr)\b[^>]*>([\s\S]*?)<\/\1>/g)) {
    const tag = m[1] ?? '';
    const inner = m[2] ?? '';
    const kind = tag.startsWith('h')
      ? 'HEADING'
      : tag === 'p'
        ? 'PARAGRAPH'
        : tag === 'li'
          ? 'LIST_ITEM'
          : 'TABLE_ROW';
    // The pattern applies to the first cell of a table row (S04-DR-030).
    const source =
      kind === 'TABLE_ROW' ? (/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/.exec(inner)?.[1] ?? '') : inner;
    const text = normalizeText(source);
    blocks.push({
      kind,
      level: kind === 'HEADING' ? Number(tag.slice(1)) : null,
      text,
      explicitId: S04_DEFAULT_CLAUSE_ID.exec(text)?.[0] ?? null,
    });
  }
  return blocks;
}

/** Well-formedness problems: unbalanced tags and entities XML does not define. */
export function wellFormednessErrors(xml: string): string[] {
  const errors: string[] = [];
  const stack: string[] = [];
  const tag = /<(\/?)([A-Za-z][\w:.-]*)((?:\s+[\w:.-]+\s*=\s*"[^"<]*")*)\s*(\/?)>/y;
  for (let i = xml.indexOf('<'); i >= 0; i = xml.indexOf('<', i + 1)) {
    tag.lastIndex = i;
    const m = tag.exec(xml);
    if (m === null) {
      errors.push(`malformed tag at offset ${String(i)}`);
      continue;
    }
    const [, closing, name = '', , selfClosing] = m;
    if (selfClosing === '/') continue;
    if (closing !== '/') stack.push(name);
    else if (stack.pop() !== name) errors.push(`unexpected </${name}> at offset ${String(i)}`);
  }
  if (stack.length > 0) errors.push(`unclosed <${stack.join('>, <')}>`);
  for (const m of xml.matchAll(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/g))
    errors.push(`undefined entity at offset ${String(m.index)}`);
  if (/<script\b/i.test(xml)) errors.push('script element');
  return errors;
}

/** Operative keywords present in `text` (S04-DR-034, whole words, case-insensitive). */
export function operativeKeywords(text: string): string[] {
  const lower = text.toLowerCase();
  return OPERATIVE_KEYWORDS.filter((k) => new RegExp(`\\b${k}\\b`).test(lower));
}
