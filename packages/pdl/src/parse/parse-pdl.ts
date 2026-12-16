import { CanonicalJsonError, type JsonValue, type Sha256 } from '@procedureos/contracts';
import { hasErrors, sortDiagnostics, type Diagnostic } from '../common/diagnostic.js';
import { defaultHasher, type Hasher } from '../common/hasher.js';
import { PARSE_LIMITS, utf8ByteLength } from '../common/limits.js';
import { readJson } from './json-tokenizer.js';
import { ParseContext } from './parse-context.js';
import { LineIndex, SourceMap } from './source-map.js';
import { readYaml } from './yaml-reader.js';

export type PdlFormat = 'yaml' | 'json';

export type ParsePdlOptions = {
  /** Forces a format; by default JSON when the first non-whitespace character is `{`. */
  readonly format?: PdlFormat;
  /** Hash implementation for `sourceHash`; defaults to the PDL hasher (IF-03 compatible). */
  readonly hasher?: Hasher;
};

type ParsePdlCommon = {
  readonly format: PdlFormat;
  /** Positions of every parsed value; partial when parsing failed. */
  readonly sourceMap: SourceMap;
  /** Sorted deterministically (S06-DR-051). */
  readonly diagnostics: readonly Diagnostic[];
};

export type ParsePdlSuccess = ParsePdlCommon & {
  readonly ok: true;
  /** JSON data model; every mapping is a null-prototype object (S06-DR-003). */
  readonly value: JsonValue;
  /** `sha256` over RFC 8785 JCS of `value`, so YAML and equivalent JSON agree (S06-DR-056). */
  readonly sourceHash: Sha256;
};

export type ParsePdlFailure = ParsePdlCommon & { readonly ok: false };

export type ParsePdlResult = ParsePdlSuccess | ParsePdlFailure;

const BOM = 0xfeff;

function detectFormat(text: string, start: number): PdlFormat {
  for (let i = start; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    if (unit === 0x20 || unit === 0x09 || unit === 0x0a || unit === 0x0d) continue;
    return unit === 0x7b ? 'json' : 'yaml';
  }
  return 'yaml';
}

/**
 * Parses PDL source text (design §5.3.1, CMP-001, S06-DR-001 … S06-DR-005). `ok` is true when
 * there is no ERROR diagnostic; only then are `value` and `sourceHash` returned, so no partial
 * document reaches later stages. Never throws for any input string.
 */
export function parsePdl(text: string, options: ParsePdlOptions = {}): ParsePdlResult {
  const tooLarge =
    text.length > PARSE_LIMITS.maxBytes ||
    (text.length * 3 > PARSE_LIMITS.maxBytes && utf8ByteLength(text) > PARSE_LIMITS.maxBytes);
  // A rejected input is never scanned for lines: the error sits at the start of the text.
  const lines = new LineIndex(tooLarge ? '' : text);
  const ctx = new ParseContext(lines);
  const start = text.charCodeAt(0) === BOM ? 1 : 0;
  const format = options.format ?? detectFormat(text, start);

  const failure = (): ParsePdlFailure => ({
    ok: false,
    format,
    sourceMap: new SourceMap(lines, ctx.spans),
    diagnostics: sortDiagnostics(ctx.diagnostics),
  });

  if (tooLarge) {
    ctx.report('DOCUMENT_TOO_LARGE', '', 0, 0, { limit: PARSE_LIMITS.maxBytes, unit: 'bytes' });
    return failure();
  }

  const parsed =
    format === 'json' ? readJson(text, start, ctx) : readYaml(text.slice(start), start, ctx);
  if (parsed === null || hasErrors(ctx.diagnostics)) return failure();

  let sourceHash: Sha256;
  try {
    sourceHash = (options.hasher ?? defaultHasher).hashCanonical(parsed.value);
  } catch (error) {
    if (!(error instanceof CanonicalJsonError)) throw error;
    ctx.syntaxError(`The document has no canonical JSON form (${error.reason}).`, start);
    return failure();
  }
  return {
    ok: true,
    format,
    value: parsed.value as JsonValue,
    sourceMap: new SourceMap(lines, ctx.spans),
    diagnostics: sortDiagnostics(ctx.diagnostics),
    sourceHash,
  };
}
