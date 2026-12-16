import type { RangeResolver, SourcePosition, SourceRange } from '../common/diagnostic.js';
import { parentPointer } from '../common/pointer.js';

/**
 * Source positions for parsed PDL (S06-DR-004). Offsets are 0-based UTF-16 indexes into the text
 * given to `parsePdl` (a stripped BOM still counts); lines and columns are 1-based and count UTF-16
 * code units. `\r\n`, `\r` and `\n` each end a line, as in CodeMirror 6 and YAML 1.2.
 */
export class LineIndex {
  readonly #starts: number[] = [0];
  readonly #length: number;

  constructor(text: string) {
    this.#length = text.length;
    for (let i = 0; i < text.length; i++) {
      const unit = text.charCodeAt(i);
      if (unit === 0x0a) this.#starts.push(i + 1);
      else if (unit === 0x0d) {
        if (text.charCodeAt(i + 1) === 0x0a) i++;
        this.#starts.push(i + 1);
      }
    }
  }

  get lineCount(): number {
    return this.#starts.length;
  }

  /** Position of `offset`, clamped to the text. */
  position(offset: number): SourcePosition {
    const at = Math.min(Math.max(0, offset), this.#length);
    let low = 0;
    let high = this.#starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if ((this.#starts[mid] ?? 0) <= at) low = mid;
      else high = mid - 1;
    }
    return { offset: at, line: low + 1, column: at - (this.#starts[low] ?? 0) + 1 };
  }

  range(start: number, end: number): SourceRange {
    return { start: this.position(start), end: this.position(Math.max(start, end)) };
  }
}

/** Offsets of one parsed value and, for object members, of its key (`-1` when absent). */
export type SourceSpan = {
  valueStart: number;
  valueEnd: number;
  keyStart: number;
  keyEnd: number;
};

/**
 * JSON Pointer → source ranges for every parsed value, with key ranges for object members.
 * Ranges are computed on demand from offsets, which keeps 200,000-node documents cheap.
 */
export class SourceMap implements RangeResolver {
  readonly #lines: LineIndex;
  readonly #spans: ReadonlyMap<string, SourceSpan>;

  constructor(lines: LineIndex, spans: ReadonlyMap<string, SourceSpan>) {
    this.#lines = lines;
    this.#spans = spans;
  }

  get size(): number {
    return this.#spans.size;
  }

  has(pointer: string): boolean {
    return this.#spans.has(pointer);
  }

  /** Every mapped pointer, in document order. */
  pointers(): string[] {
    return [...this.#spans.keys()];
  }

  valueRange(pointer: string): SourceRange | null {
    const span = this.#spans.get(pointer);
    return span === undefined ? null : this.#lines.range(span.valueStart, span.valueEnd);
  }

  /** Range of the member name; `null` for the root, array elements and unmapped pointers. */
  keyRange(pointer: string): SourceRange | null {
    const span = this.#spans.get(pointer);
    return span === undefined || span.keyStart < 0
      ? null
      : this.#lines.range(span.keyStart, span.keyEnd);
  }

  /**
   * The range for a diagnostic at `pointer`. A mapped pointer gives its `part` (a key request
   * falls back to the value when there is no key). An unmapped pointer, such as a missing field,
   * resolves to its nearest mapped ancestor's key, or that ancestor's value when it has no key.
   */
  resolve(
    pointer: string,
    part: 'key' | 'value' = 'value',
  ): { pointer: string; range: SourceRange } | null {
    if (this.#spans.has(pointer)) {
      const range = (part === 'key' ? this.keyRange(pointer) : null) ?? this.valueRange(pointer);
      return range === null ? null : { pointer, range };
    }
    for (let at = parentPointer(pointer); at !== null; at = parentPointer(at)) {
      if (this.#spans.has(at)) {
        const range = this.keyRange(at) ?? this.valueRange(at);
        return range === null ? null : { pointer: at, range };
      }
    }
    return null;
  }

  resolveRange(pointer: string, part: 'key' | 'value' = 'value'): SourceRange | null {
    return this.resolve(pointer, part)?.range ?? null;
  }

  positionAt(offset: number): SourcePosition {
    return this.#lines.position(offset);
  }
}
