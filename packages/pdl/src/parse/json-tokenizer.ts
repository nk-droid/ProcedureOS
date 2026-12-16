import { appendPointer } from '../common/pointer.js';
import { createPdlObject, type ParseContext, type PdlObject } from './parse-context.js';
import type { SourceSpan } from './source-map.js';

/**
 * Strict RFC 8259 reader with positions (T06-004). Iterative, with an explicit container stack,
 * so nesting is bounded by the parse limits rather than the call stack. The first syntax error
 * is fatal (S06-DR-005); duplicate, forbidden and malformed keys are reported and parsing goes on.
 */

type Slot = {
  /** Pointer of the value about to be read. */
  pointer: string;
  keyStart: number;
  keyEnd: number;
  /** True inside a dropped member: parse for syntax and limits, record nothing. */
  discard: boolean;
};

type ObjectFrame = {
  kind: 'object';
  value: PdlObject;
  pointer: string;
  span: SourceSpan | null;
  depth: number;
  discard: boolean;
  /** Current member: name (`null` when dropped), pointer and key offsets. */
  key: string | null;
  member: string;
  keyStart: number;
  keyEnd: number;
};

type ArrayFrame = {
  kind: 'array';
  value: unknown[];
  pointer: string;
  span: SourceSpan | null;
  depth: number;
  discard: boolean;
  index: number;
};

type Frame = ObjectFrame | ArrayFrame;

const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const HEX4 = /^[0-9a-fA-F]{4}$/;
const ESCAPES: Readonly<Record<string, string>> = {
  '"': '"',
  '\\': '\\',
  '/': '/',
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
};

function isWhitespace(unit: number): boolean {
  return unit === 0x20 || unit === 0x09 || unit === 0x0a || unit === 0x0d;
}

function describeChar(text: string, at: number): string {
  if (at >= text.length) return 'end of input';
  const unit = text.charCodeAt(at);
  return unit < 0x20 || unit === 0x7f
    ? `U+${unit.toString(16).toUpperCase().padStart(4, '0')}`
    : `"${String.fromCodePoint(text.codePointAt(at) ?? unit)}"`;
}

class JsonReader {
  readonly #text: string;
  readonly #ctx: ParseContext;
  readonly #stack: Frame[] = [];
  #pos: number;
  #root: unknown = null;

  constructor(text: string, start: number, ctx: ParseContext) {
    this.#text = text;
    this.#ctx = ctx;
    this.#pos = start;
  }

  read(): { value: unknown } | null {
    let expectValue = true;
    for (;;) {
      this.#skipWhitespace();
      if (expectValue) {
        const next = this.#readValue();
        if (next === null) return null;
        expectValue = next === 'member-value';
        continue;
      }
      const frame = this.#stack.at(-1);
      if (frame === undefined) {
        if (this.#pos < this.#text.length) {
          return this.#fail('Unexpected data after the JSON document.', this.#pos);
        }
        return { value: this.#root };
      }
      const unit = this.#text.charCodeAt(this.#pos);
      if (unit === 0x2c) {
        this.#pos++;
        if (frame.kind === 'object' && !this.#readMember(frame)) return null;
        expectValue = true;
        continue;
      }
      if (unit === (frame.kind === 'object' ? 0x7d : 0x5d)) {
        this.#pos++;
        this.#close(frame);
        continue;
      }
      const expected = frame.kind === 'object' ? '}' : ']';
      return this.#fail(
        `Expected "," or "${expected}", found ${describeChar(this.#text, this.#pos)}.`,
        this.#pos,
      );
    }
  }

  /**
   * Reads one value. Returns `member-value` when an object was opened and its first member name
   * read (a value follows), `done` when a complete value was read, `null` after a fatal error.
   */
  #readValue(): 'member-value' | 'done' | null {
    const text = this.#text;
    const pos = this.#pos;
    if (pos >= text.length) return this.#fail('Unexpected end of input; expected a value.', pos);
    const unit = text.charCodeAt(pos);
    const slot = this.#slot();

    if (unit === 0x7b || unit === 0x5b) {
      const depth = (this.#stack.at(-1)?.depth ?? 0) + 1;
      if (!this.#ctx.checkDepth(depth, pos) || !this.#ctx.countNode(pos)) return null;
      const span = slot.discard
        ? null
        : { valueStart: pos, valueEnd: pos + 1, keyStart: slot.keyStart, keyEnd: slot.keyEnd };
      if (span !== null) this.#ctx.addSpan(slot.pointer, span);
      const common = { pointer: slot.pointer, span, depth, discard: slot.discard };
      const frame: Frame =
        unit === 0x7b
          ? {
              ...common,
              kind: 'object',
              value: createPdlObject(),
              key: null,
              member: '',
              keyStart: -1,
              keyEnd: -1,
            }
          : { ...common, kind: 'array', value: [], index: 0 };
      this.#store(frame.value);
      this.#stack.push(frame);
      this.#pos++;
      this.#skipWhitespace();
      if (this.#text.charCodeAt(this.#pos) === (frame.kind === 'object' ? 0x7d : 0x5d)) {
        this.#pos++;
        this.#close(frame);
        return 'done';
      }
      if (frame.kind === 'array') return 'member-value';
      return this.#readMember(frame) ? 'member-value' : null;
    }

    let value: unknown;
    let end: number;
    if (unit === 0x22) {
      const string = this.#readString();
      if (string === null) return null;
      ({ value, end } = string);
    } else if (unit === 0x2d || (unit >= 0x30 && unit <= 0x39)) {
      NUMBER.lastIndex = pos;
      const match = NUMBER.exec(text);
      if (match === null) return this.#fail('Invalid number.', pos);
      value = Number(match[0]);
      end = pos + match[0].length;
    } else if (text.startsWith('true', pos)) {
      value = true;
      end = pos + 4;
    } else if (text.startsWith('false', pos)) {
      value = false;
      end = pos + 5;
    } else if (text.startsWith('null', pos)) {
      value = null;
      end = pos + 4;
    } else {
      return this.#fail(`Unexpected ${describeChar(text, pos)}; expected a value.`, pos);
    }
    if (!this.#ctx.countNode(pos)) return null;
    if (!slot.discard) {
      value = this.#ctx.checkScalar(value, slot.pointer, pos, end);
      this.#ctx.addSpan(slot.pointer, {
        valueStart: pos,
        valueEnd: end,
        keyStart: slot.keyStart,
        keyEnd: slot.keyEnd,
      });
    }
    this.#store(value);
    this.#pos = end;
    return 'done';
  }

  /** Reads `"name":` for the next member of `frame` and decides whether it is kept. */
  #readMember(frame: ObjectFrame): boolean {
    this.#skipWhitespace();
    const keyStart = this.#pos;
    if (this.#text.charCodeAt(keyStart) !== 0x22) {
      const found = describeChar(this.#text, keyStart);
      this.#fail(`Expected a member name in double quotes, found ${found}.`, keyStart);
      return false;
    }
    const key = this.#readString();
    if (key === null) return false;
    this.#pos = key.end;
    if (!this.#ctx.countNode(keyStart)) return false;
    this.#skipWhitespace();
    if (this.#text.charCodeAt(this.#pos) !== 0x3a) {
      const found = describeChar(this.#text, this.#pos);
      this.#fail(`Expected ":" after the member name, found ${found}.`, this.#pos);
      return false;
    }
    this.#pos++;
    const keep =
      !frame.discard &&
      this.#ctx.acceptKey(frame.value, frame.pointer, key.value, keyStart, key.end);
    frame.key = keep ? key.value : null;
    frame.member = appendPointer(frame.pointer, key.value);
    frame.keyStart = keyStart;
    frame.keyEnd = key.end;
    return true;
  }

  #readString(): { value: string; end: number } | null {
    const text = this.#text;
    const open = this.#pos;
    let i = open + 1;
    let chunk = i;
    let out = '';
    for (;;) {
      if (i >= text.length) return this.#fail('Unterminated string.', open);
      const unit = text.charCodeAt(i);
      if (unit === 0x22) return { value: out + text.slice(chunk, i), end: i + 1 };
      if (unit < 0x20) {
        return this.#fail(`Unescaped control character ${describeChar(text, i)} in a string.`, i);
      }
      if (unit !== 0x5c) {
        i++;
        continue;
      }
      out += text.slice(chunk, i);
      const escape = text.charAt(i + 1);
      if (escape === 'u') {
        const hex = text.slice(i + 2, i + 6);
        if (!HEX4.test(hex)) return this.#fail('Invalid \\u escape; expected four hex digits.', i);
        out += String.fromCharCode(Number.parseInt(hex, 16));
        i += 6;
      } else {
        const decoded = Object.hasOwn(ESCAPES, escape) ? ESCAPES[escape] : undefined;
        if (decoded === undefined) return this.#fail(`Invalid escape sequence "\\${escape}".`, i);
        out += decoded;
        i += 2;
      }
      chunk = i;
    }
  }

  /** Where the next value goes: its pointer, member key offsets and whether it is dropped. */
  #slot(): Slot {
    const parent = this.#stack.at(-1);
    if (parent === undefined) return { pointer: '', keyStart: -1, keyEnd: -1, discard: false };
    if (parent.kind === 'array') {
      const pointer = appendPointer(parent.pointer, parent.index);
      return { pointer, keyStart: -1, keyEnd: -1, discard: parent.discard };
    }
    return {
      pointer: parent.member,
      keyStart: parent.keyStart,
      keyEnd: parent.keyEnd,
      discard: parent.discard || parent.key === null,
    };
  }

  #store(value: unknown): void {
    const parent = this.#stack.at(-1);
    if (parent === undefined) this.#root = value;
    else if (parent.kind === 'array') {
      if (!parent.discard) parent.value.push(value);
      parent.index++;
    } else if (!parent.discard && parent.key !== null) parent.value[parent.key] = value;
  }

  #close(frame: Frame): void {
    if (frame.span !== null) frame.span.valueEnd = this.#pos;
    this.#stack.pop();
  }

  #skipWhitespace(): void {
    while (this.#pos < this.#text.length && isWhitespace(this.#text.charCodeAt(this.#pos))) {
      this.#pos++;
    }
  }

  #fail(detail: string, at: number): null {
    this.#ctx.syntaxError(detail, at, Math.min(at + 1, this.#text.length));
    return null;
  }
}

/** Reads one JSON document from `start`; `null` after a fatal error (already reported). */
export function readJson(
  text: string,
  start: number,
  ctx: ParseContext,
): { value: unknown } | null {
  return new JsonReader(text, start, ctx).read();
}
