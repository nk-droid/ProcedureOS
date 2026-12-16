/**
 * The safe regex subset of `matches` (design §4.4.7): literals, `.`, classes, `\d \w \s` (and
 * their negations outside classes), anchors, groups, alternation and `* + ? {m,n}`. Patterns
 * compile to a Thompson NFA of at most 512 states, simulated in O(|input| × states) with
 * search semantics over code points. Backreferences, lookaround, lazy quantifiers and Unicode
 * properties are rejected, so no pattern can backtrack catastrophically.
 */

export const REGEX_LIMITS = { patternChars: 256, states: 512, repeat: 100 } as const;

export type RegexError = { readonly kind: 'invalid' | 'limit'; readonly detail: string };

type Range = readonly [number, number];
type CharSet = { readonly negated: boolean; readonly ranges: readonly Range[] };

type RNode =
  | { readonly k: 'empty' }
  | { readonly k: 'set'; readonly set: CharSet }
  | { readonly k: 'bol' }
  | { readonly k: 'eol' }
  | { readonly k: 'cat'; readonly items: readonly RNode[] }
  | { readonly k: 'alt'; readonly items: readonly RNode[] }
  | { readonly k: 'rep'; readonly e: RNode; readonly min: number; readonly max: number | null };

const DIGIT: readonly Range[] = [[48, 57]];
const WORD: readonly Range[] = [
  [48, 57],
  [65, 90],
  [95, 95],
  [97, 122],
];
/** The same set as ECMAScript `\s`. */
const SPACE: readonly Range[] = [
  [9, 13],
  [32, 32],
  [0xa0, 0xa0],
  [0x1680, 0x1680],
  [0x2000, 0x200a],
  [0x2028, 0x2029],
  [0x202f, 0x202f],
  [0x205f, 0x205f],
  [0x3000, 0x3000],
  [0xfeff, 0xfeff],
];
const LINE_TERMINATORS: readonly Range[] = [
  [10, 10],
  [13, 13],
  [0x2028, 0x2029],
];
const SYNTAX_CHARS = new Set('^$\\.*+?()[]{}|/-');
const CONTROL_ESCAPES: Readonly<Record<string, number>> = { n: 10, t: 9, r: 13, f: 12, v: 11 };

class RegexFailure extends Error {
  constructor(readonly failure: RegexError) {
    super(failure.detail);
  }
}

const invalid = (detail: string): never => {
  throw new RegexFailure({ kind: 'invalid', detail });
};

class RegexParser {
  #pos = 0;
  readonly #chars: readonly string[];

  constructor(pattern: string) {
    this.#chars = Array.from(pattern);
  }

  get #peek(): string | undefined {
    return this.#chars[this.#pos];
  }

  #next(): string {
    const char = this.#chars[this.#pos];
    if (char === undefined) return invalid('unexpected end of pattern');
    this.#pos += 1;
    return char;
  }

  parse(): RNode {
    const node = this.#alternation();
    if (this.#peek !== undefined) invalid('unmatched ")"');
    return node;
  }

  #alternation(): RNode {
    const items = [this.#concatenation()];
    while (this.#peek === '|') {
      this.#pos += 1;
      items.push(this.#concatenation());
    }
    return items.length === 1 && items[0] !== undefined ? items[0] : { k: 'alt', items };
  }

  #concatenation(): RNode {
    const items: RNode[] = [];
    while (this.#peek !== undefined && this.#peek !== '|' && this.#peek !== ')') {
      items.push(this.#repeat());
    }
    if (items.length === 0) return { k: 'empty' };
    return items.length === 1 && items[0] !== undefined ? items[0] : { k: 'cat', items };
  }

  #repeat(): RNode {
    const atom = this.#atom();
    const quantifier = this.#quantifier();
    if (quantifier === null) return atom;
    if (atom.k === 'bol' || atom.k === 'eol') invalid('nothing to repeat');
    const following = this.#peek;
    if (following === '?') invalid('lazy quantifiers are not supported');
    if (following === '*' || following === '+' || following === '{') {
      invalid('a quantifier cannot follow a quantifier');
    }
    return { k: 'rep', e: atom, ...quantifier };
  }

  #quantifier(): { min: number; max: number | null } | null {
    const char = this.#peek;
    if (char === '*' || char === '+' || char === '?') {
      this.#pos += 1;
      if (char === '*') return { min: 0, max: null };
      return char === '+' ? { min: 1, max: null } : { min: 0, max: 1 };
    }
    if (char !== '{') return null;
    this.#pos += 1;
    const min = this.#digits();
    if (min === null) return invalid('incomplete quantifier');
    let max: number | null = min;
    if (this.#peek === ',') {
      this.#pos += 1;
      max = this.#digits();
    }
    if (this.#peek !== '}') invalid('incomplete quantifier');
    this.#pos += 1;
    if (min > REGEX_LIMITS.repeat || (max !== null && max > REGEX_LIMITS.repeat)) {
      throw new RegexFailure({ kind: 'limit', detail: `repetition counts are limited to 100` });
    }
    if (max !== null && max < min) invalid('numbers out of order in {} quantifier');
    return { min, max };
  }

  #digits(): number | null {
    let text = '';
    while (this.#peek !== undefined && this.#peek >= '0' && this.#peek <= '9') {
      text += this.#next();
    }
    if (text === '') return null;
    return text.length > 4 ? REGEX_LIMITS.repeat + 1 : Number(text);
  }

  #atom(): RNode {
    const char = this.#next();
    if (char === '(') {
      if (this.#peek === '?') invalid('lookaround and group modifiers are not supported');
      const inner = this.#alternation();
      if (this.#peek !== ')') invalid('unterminated group');
      this.#pos += 1;
      return inner;
    }
    if (char === '[') return { k: 'set', set: this.#class() };
    if (char === '.') return { k: 'set', set: { negated: true, ranges: LINE_TERMINATORS } };
    if (char === '^') return { k: 'bol' };
    if (char === '$') return { k: 'eol' };
    if (char === '\\') return { k: 'set', set: this.#escape(false) };
    if (char === '*' || char === '+' || char === '?') return invalid('nothing to repeat');
    if (char === '{' || char === '}' || char === ']' || char === ')') {
      return invalid(`escape "${char}" to match it literally`);
    }
    return literal(char);
  }

  #escape(inClass: boolean): CharSet {
    const char = this.#peek;
    if (char === undefined) return invalid('the pattern ends with a backslash');
    this.#pos += 1;
    if (char === 'd' || char === 'w' || char === 's') {
      return { negated: false, ranges: char === 'd' ? DIGIT : char === 'w' ? WORD : SPACE };
    }
    if (char === 'D' || char === 'W' || char === 'S') {
      if (inClass) invalid(`\\${char} is not supported inside a class`);
      return { negated: true, ranges: char === 'D' ? DIGIT : char === 'W' ? WORD : SPACE };
    }
    if (char >= '0' && char <= '9') return invalid('backreferences are not supported');
    const control = CONTROL_ESCAPES[char];
    if (control !== undefined) return { negated: false, ranges: [[control, control]] };
    if (SYNTAX_CHARS.has(char)) return literal(char).set;
    return invalid(`unsupported escape "\\${char}"`);
  }

  #class(): CharSet {
    const negated = this.#peek === '^';
    if (negated) this.#pos += 1;
    if (this.#peek === ']') invalid('empty character class');
    const ranges: Range[] = [];
    for (;;) {
      const char = this.#peek;
      if (char === undefined) return invalid('unterminated character class');
      if (char === ']') {
        this.#pos += 1;
        return { negated, ranges };
      }
      const low = this.#classAtom();
      if (
        this.#peek === '-' &&
        this.#chars[this.#pos + 1] !== ']' &&
        this.#chars[this.#pos + 1] !== undefined
      ) {
        this.#pos += 1;
        const high = this.#classAtom();
        const [lo] = single(low);
        const [hi] = single(high);
        if (lo > hi) invalid('range out of order in character class');
        ranges.push([lo, hi]);
      } else {
        ranges.push(...low.ranges);
      }
    }
  }

  #classAtom(): CharSet {
    const char = this.#next();
    return char === '\\' ? this.#escape(true) : literal(char).set;
  }
}

function literal(char: string): { k: 'set'; set: CharSet } {
  const code = char.codePointAt(0) ?? 0;
  return { k: 'set', set: { negated: false, ranges: [[code, code]] } };
}

function single(set: CharSet): Range {
  const [range] = set.ranges;
  if (set.ranges.length !== 1 || range === undefined || range[0] !== range[1]) {
    return invalid('a class escape cannot bound a range');
  }
  return range;
}

const SET = 0;
const SPLIT = 1;
const BOL = 2;
const EOL = 3;
const MATCH = 4;

/** A compiled pattern; `test` is a linear-time search. */
export class SafeRegex {
  readonly #kind: number[] = [];
  readonly #set: (CharSet | null)[] = [];
  readonly #out1: number[] = [];
  readonly #out2: number[] = [];
  readonly #start: number;

  constructor(root: RNode) {
    const match = this.#state(MATCH, null);
    this.#start = this.#emit(root, match);
  }

  get stateCount(): number {
    return this.#kind.length;
  }

  #state(kind: number, set: CharSet | null, out1 = -1, out2 = -1): number {
    if (this.#kind.length >= REGEX_LIMITS.states) {
      throw new RegexFailure({ kind: 'limit', detail: 'the pattern needs more than 512 states' });
    }
    this.#kind.push(kind);
    this.#set.push(set);
    this.#out1.push(out1);
    this.#out2.push(out2);
    return this.#kind.length - 1;
  }

  /** Emits `node` so that it continues at `next`; returns its entry state. */
  #emit(node: RNode, next: number): number {
    if (node.k === 'empty') return next;
    if (node.k === 'set') return this.#state(SET, node.set, next);
    if (node.k === 'bol' || node.k === 'eol')
      return this.#state(node.k === 'bol' ? BOL : EOL, null, next);
    if (node.k === 'cat') {
      let entry = next;
      for (let index = node.items.length - 1; index >= 0; index -= 1) {
        const item = node.items[index];
        if (item !== undefined) entry = this.#emit(item, entry);
      }
      return entry;
    }
    if (node.k === 'alt') {
      const entries = node.items.map((item) => this.#emit(item, next));
      let entry = entries.pop() ?? next;
      while (entries.length > 0) entry = this.#state(SPLIT, null, entries.pop() ?? next, entry);
      return entry;
    }
    let entry = next;
    if (node.max === null) {
      const loop = this.#state(SPLIT, null, -1, next);
      this.#out1[loop] = this.#emit(node.e, loop);
      entry = loop;
    } else {
      for (let copy = node.min; copy < node.max; copy += 1) {
        entry = this.#state(SPLIT, null, this.#emit(node.e, entry), next);
      }
    }
    for (let copy = 0; copy < node.min; copy += 1) entry = this.#emit(node.e, entry);
    return entry;
  }

  /** Whether the pattern matches anywhere in `input` (code points, no flags). */
  test(input: string): boolean {
    const chars = Array.from(input, (char) => char.codePointAt(0) ?? 0);
    const marks = new Int32Array(this.#kind.length).fill(-1);
    let carried: number[] = [];
    const stack: number[] = [];
    for (let pos = 0; pos <= chars.length; pos += 1) {
      const current: number[] = [];
      stack.push(...carried, this.#start);
      while (stack.length > 0) {
        const state = stack.pop() ?? -1;
        if (state < 0 || marks[state] === pos) continue;
        marks[state] = pos;
        const kind = this.#kind[state];
        if (kind === MATCH) return true;
        if (kind === SET) current.push(state);
        else if (kind === SPLIT) stack.push(this.#out2[state] ?? -1, this.#out1[state] ?? -1);
        else if ((kind === BOL && pos === 0) || (kind === EOL && pos === chars.length)) {
          stack.push(this.#out1[state] ?? -1);
        }
      }
      const char = chars[pos];
      if (char === undefined) break;
      carried = [];
      for (const state of current) {
        const set = this.#set[state];
        if (set !== undefined && set !== null && inSet(set, char))
          carried.push(this.#out1[state] ?? -1);
      }
    }
    return false;
  }
}

function inSet(set: CharSet, char: number): boolean {
  let found = false;
  for (const [lo, hi] of set.ranges) {
    if (char >= lo && char <= hi) {
      found = true;
      break;
    }
  }
  return found !== set.negated;
}

export type RegexResult =
  | { readonly ok: true; readonly regex: SafeRegex }
  | { readonly ok: false; readonly error: RegexError };

const CACHE_SIZE = 256;
const cache = new Map<string, RegexResult>();

/** Compiles (and caches) a pattern of the safe subset. */
export function compileRegex(pattern: string): RegexResult {
  const cached = cache.get(pattern);
  if (cached !== undefined) return cached;
  let result: RegexResult;
  if (pattern.length > REGEX_LIMITS.patternChars) {
    result = {
      ok: false,
      error: { kind: 'limit', detail: 'patterns are limited to 256 characters' },
    };
  } else {
    try {
      result = { ok: true, regex: new SafeRegex(new RegexParser(pattern).parse()) };
    } catch (error) {
      if (!(error instanceof RegexFailure)) throw error;
      result = { ok: false, error: error.failure };
    }
  }
  if (cache.size >= CACHE_SIZE) cache.clear();
  cache.set(pattern, result);
  return result;
}
