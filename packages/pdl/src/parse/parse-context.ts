import type { Diagnostic, DiagnosticParams } from '../common/diagnostic.js';
import { pdlDiagnostic, type PdlDiagnosticCode } from '../common/diagnostic-codes.js';
import { PARSE_LIMITS } from '../common/limits.js';
import { appendPointer } from '../common/pointer.js';
import { isForbiddenKey } from './forbidden-keys.js';
import type { LineIndex, SourceSpan } from './source-map.js';

/** A parsed mapping: null prototype, so no key can reach `Object.prototype` (S06-DR-003). */
export type PdlObject = Record<string, unknown>;

export function createPdlObject(): PdlObject {
  return Object.create(null) as PdlObject;
}

const LONE_SURROGATE = /\p{Cs}/u;

/**
 * State shared by the YAML and JSON readers: diagnostics, source spans, node budget and the
 * checks that must behave identically for both formats (forbidden and duplicate keys, lone
 * surrogates, non-finite numbers). All offsets are absolute in the text given to `parsePdl`.
 */
export class ParseContext {
  readonly diagnostics: Diagnostic[] = [];
  readonly spans = new Map<string, SourceSpan>();
  readonly lines: LineIndex;
  nodes = 0;

  constructor(lines: LineIndex) {
    this.lines = lines;
  }

  report(
    code: PdlDiagnosticCode,
    pointer: string,
    start: number,
    end: number,
    params?: DiagnosticParams,
  ): void {
    this.diagnostics.push(
      pdlDiagnostic(code, {
        pointer,
        range: this.lines.range(start, end),
        ...(params === undefined ? {} : { params }),
      }),
    );
  }

  /** Reports a fatal syntax error: the one `PDL_PARSE_ERROR` of S06-DR-005. */
  syntaxError(detail: string, start: number, end = start): void {
    this.report('PDL_PARSE_ERROR', '', start, end, { detail });
  }

  /** Counts a node; reports `DOCUMENT_TOO_LARGE` and returns false once over the budget. */
  countNode(offset: number): boolean {
    this.nodes++;
    if (this.nodes <= PARSE_LIMITS.maxNodes) return true;
    this.report('DOCUMENT_TOO_LARGE', '', offset, offset, {
      limit: PARSE_LIMITS.maxNodes,
      unit: 'nodes',
    });
    return false;
  }

  /** Reports `DOCUMENT_TOO_DEEP` and returns false when a collection at `depth` is too deep. */
  checkDepth(depth: number, offset: number): boolean {
    if (depth <= PARSE_LIMITS.maxDepth) return true;
    this.report('DOCUMENT_TOO_DEEP', '', offset, offset, { limit: PARSE_LIMITS.maxDepth });
    return false;
  }

  /**
   * Decides whether member `key` of `target` (at `pointer`) is kept. Forbidden, duplicate and
   * malformed keys are reported and dropped, together with their values.
   */
  acceptKey(target: PdlObject, pointer: string, key: string, start: number, end: number): boolean {
    const member = appendPointer(pointer, key);
    if (LONE_SURROGATE.test(key)) {
      this.report('PDL_PARSE_ERROR', pointer, start, end, {
        detail: 'A key contains an unpaired UTF-16 surrogate.',
      });
      return false;
    }
    if (isForbiddenKey(key)) {
      this.report('FORBIDDEN_KEY', member, start, end, { key });
      return false;
    }
    if (Object.hasOwn(target, key)) {
      this.report('YAML_DUPLICATE_KEY', member, start, end, { key });
      return false;
    }
    return true;
  }

  /** Checks a scalar both formats can produce; returns the value to store. */
  checkScalar(value: unknown, pointer: string, start: number, end: number): unknown {
    if (typeof value === 'number' && !Number.isFinite(value)) {
      this.report('PDL_PARSE_ERROR', pointer, start, end, {
        detail: 'Numbers must be finite; infinity and NaN have no JSON form.',
      });
      return null;
    }
    if (typeof value === 'string' && LONE_SURROGATE.test(value)) {
      this.report('PDL_PARSE_ERROR', pointer, start, end, {
        detail: 'A string contains an unpaired UTF-16 surrogate.',
      });
      return null;
    }
    return value;
  }

  addSpan(pointer: string, span: SourceSpan): void {
    this.spans.set(pointer, span);
  }
}
