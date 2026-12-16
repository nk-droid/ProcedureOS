import type { SourceMark, SourceMarkKind } from '@procedureos/contracts';

/**
 * Text normalization (S04-DR-021): zero-width characters (U+200B–U+200D, U+FEFF) are removed,
 * NBSP and every other whitespace run become one space, the result is trimmed and put in Unicode
 * NFC. Case and punctuation are kept. Lone surrogates become U+FFFD so the text always encodes as
 * UTF-8 and canonical JSON. Marks are remapped onto the normalized text, in UTF-16 code units.
 *
 * NFC runs per cluster (a starter with its combining marks and Hangul vowel or final jamo), so
 * every cluster maps to one output range and mark boundaries stay on cluster edges. If the
 * clustered result ever differed from whole-string NFC, the whole-string form wins and the marks
 * are dropped: the text is what the hashes cover.
 */

/** A mark over the raw text before normalization. */
export type RawMark = {
  readonly start: number;
  readonly end: number;
  readonly kind: SourceMarkKind;
  readonly href?: string;
};

export type NormalizedText = { readonly text: string; readonly marks: readonly SourceMark[] };

const isZeroWidth = (cp: number) => (cp >= 0x200b && cp <= 0x200d) || cp === 0xfeff;

/** The code points JavaScript's `\s` matches, NBSP included. */
function isSpace(cp: number): boolean {
  if (cp <= 0x20) return cp === 0x20 || (cp >= 0x09 && cp <= 0x0d);
  return (
    cp === 0xa0 ||
    cp === 0x1680 ||
    (cp >= 0x2000 && cp <= 0x200a) ||
    cp === 0x2028 ||
    cp === 0x2029 ||
    cp === 0x202f ||
    cp === 0x205f ||
    cp === 0x3000
  );
}

const MARK = /^\p{M}$/u;

/** Continues the previous cluster for NFC: a combining mark, or a Hangul medial or final jamo. */
const joinsPrevious = (ch: string, cp: number) =>
  (cp >= 0x1160 && cp <= 0x11ff) || (cp >= 0x0300 && MARK.test(ch));

const isLoneSurrogate = (cp: number) => cp >= 0xd800 && cp <= 0xdfff;

type Collapsed = { readonly text: string; readonly map: Int32Array };

/** Removes zero-width characters, collapses and trims whitespace; `map[i]` is raw index → output. */
function collapse(raw: string): Collapsed {
  const parts: string[] = [];
  const map = new Int32Array(raw.length + 1);
  let length = 0;
  let pendingSpace = false;
  for (let i = 0; i < raw.length;) {
    const cp = raw.codePointAt(i) ?? 0;
    const width = cp > 0xffff ? 2 : 1;
    if (isZeroWidth(cp) || isSpace(cp)) {
      if (!isZeroWidth(cp) && length > 0) pendingSpace = true;
      map[i] = length;
      i += 1;
      continue;
    }
    if (pendingSpace) {
      parts.push(' ');
      length += 1;
      pendingSpace = false;
    }
    map[i] = length;
    if (width === 2) map[i + 1] = length;
    parts.push(isLoneSurrogate(cp) ? '�' : raw.slice(i, i + width));
    length += width;
    i += width;
  }
  map[raw.length] = length;
  return { text: parts.join(''), map };
}

type Composed = {
  readonly text: string;
  /** Collapsed index → NFC index, for mark starts and ends; absent when marks must be dropped. */
  readonly maps?: { readonly start: Int32Array; readonly end: Int32Array };
};

function compose(text: string): Composed {
  const whole = text.normalize('NFC');
  const start = new Int32Array(text.length + 1);
  const end = new Int32Array(text.length + 1);
  if (whole === text) {
    for (let i = 0; i <= text.length; i += 1) start[i] = end[i] = i;
    return { text, maps: { start, end } };
  }
  const parts: string[] = [];
  let length = 0;
  for (let i = 0; i < text.length;) {
    let j = i + ((text.codePointAt(i) ?? 0) > 0xffff ? 2 : 1);
    for (;;) {
      if (j >= text.length) break;
      const cp = text.codePointAt(j) ?? 0;
      const width = cp > 0xffff ? 2 : 1;
      if (!joinsPrevious(text.slice(j, j + width), cp)) break;
      j += width;
    }
    const cluster = text.slice(i, j).normalize('NFC');
    for (let k = i; k < j; k += 1) {
      start[k] = length;
      end[k] = k === i ? length : length + cluster.length;
    }
    parts.push(cluster);
    length += cluster.length;
    i = j;
  }
  start[text.length] = end[text.length] = length;
  const clustered = parts.join('');
  return clustered === whole ? { text: whole, maps: { start, end } } : { text: whole };
}

const KIND_ORDER: Readonly<Record<SourceMarkKind, number>> = {
  STRONG: 0,
  EM: 1,
  CODE: 2,
  LINK: 3,
  MENTION: 4,
  STATUS: 5,
};

/** Code-unit order, independent of locale and ICU version. */
const compareStrings = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const compareMarks = (a: SourceMark, b: SourceMark) =>
  a.start - b.start ||
  a.end - b.end ||
  KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
  compareStrings(a.href ?? '', b.href ?? '');

/** Merges overlapping or touching marks of the same kind and href; sorted by position. */
export function mergeMarks(marks: readonly SourceMark[]): SourceMark[] {
  const byKey = new Map<string, SourceMark[]>();
  for (const mark of marks) {
    const key = `${mark.kind}\u0000${mark.href ?? ''}`;
    const list = byKey.get(key) ?? [];
    list.push(mark);
    byKey.set(key, list);
  }
  const merged: SourceMark[] = [];
  for (const list of byKey.values()) {
    list.sort(compareMarks);
    let current: SourceMark | undefined;
    for (const mark of list) {
      if (current !== undefined && mark.start <= current.end) {
        if (mark.end > current.end) current = { ...current, end: mark.end };
        continue;
      }
      if (current !== undefined) merged.push(current);
      current = mark;
    }
    if (current !== undefined) merged.push(current);
  }
  return merged.sort(compareMarks);
}

/** Normalizes `raw` and remaps `marks` onto the result; empty marks are dropped. */
export function normalizeText(raw: string, marks: readonly RawMark[] = []): NormalizedText {
  const collapsed = collapse(raw);
  const composed = compose(collapsed.text);
  const { text, maps } = composed;
  if (maps === undefined || marks.length === 0) return { text, marks: [] };
  const mapped: SourceMark[] = [];
  for (const mark of marks) {
    const rawStart = Math.max(0, Math.min(mark.start, raw.length));
    const rawEnd = Math.max(0, Math.min(mark.end, raw.length));
    let start = maps.start[collapsed.map[rawStart] ?? 0] ?? 0;
    let end = maps.end[collapsed.map[rawEnd] ?? 0] ?? 0;
    while (start < end && text[start] === ' ') start += 1;
    while (end > start && text[end - 1] === ' ') end -= 1;
    if (end <= start) continue;
    mapped.push(
      mark.href === undefined
        ? { start, end, kind: mark.kind }
        : { start, end, kind: mark.kind, href: mark.href },
    );
  }
  return { text, marks: mergeMarks(mapped) };
}

/** Normalized text without marks. */
export const normalizePlain = (raw: string): string => normalizeText(raw).text;

const LOOSE_REMOVED = /[\p{P}\s]/gu;

/**
 * The loose form of a normalized text for `looseHash` (S04-DR-036): lowercased, with punctuation
 * and whitespace removed, so whitespace and punctuation edits hash alike. NFC runs again because
 * removing a space can bring a base character and its combining mark together.
 */
export const looseText = (text: string): string =>
  text.replace(LOOSE_REMOVED, '').toLowerCase().normalize('NFC');
