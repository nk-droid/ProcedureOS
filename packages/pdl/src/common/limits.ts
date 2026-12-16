/**
 * Hard limits for PDL documents. Parse limits bound work before schema validation (S06-DR-001,
 * S06-DR-002); document limits are enforced by the schema as `LIMIT_EXCEEDED` (S06-DR-012).
 */

export const PARSE_LIMITS = {
  /** UTF-8 bytes of the source text, BOM included (S06-DR-001). */
  maxBytes: 1_048_576,
  /** Nested mappings and sequences; the root collection is depth 1 (S06-DR-002). */
  maxDepth: 64,
  /**
   * YAML nodes (collections, scalars and keys; JSON values and member names). Design §5.3.1 and
   * T06-004 set 200,000; S06-DR-002 says 50,000. The design value is used until the spec agrees.
   */
  maxNodes: 200_000,
} as const;

/** S06-DR-012. */
export const DOCUMENT_LIMITS = {
  nodes: 500,
  transitions: 1_500,
  decisionRules: 200,
  obligations: 200,
  inputs: 200,
  variables: 200,
  outputs: 100,
  roles: 100,
  imports: 20,
  inlineEvidenceContracts: 100,
  forms: 100,
  fieldsPerForm: 200,
  exceptions: 100,
  i18nLocales: 30,
  labelChars: 500,
  descriptionChars: 10_000,
  expressions: 2_000,
} as const;

/** `x-` extension values hold any JSON value up to this many UTF-8 bytes (S06-DR-008). */
export const EXTENSION_VALUE_MAX_BYTES = 65_536;

/** Diagnostics retained per compilation; the rest are counted only (S06-DR-051). */
export const MAX_DIAGNOSTICS = 2_000;

/**
 * UTF-8 length of a JavaScript string without allocating. A lone surrogate counts as the three
 * bytes of U+FFFD, which is what a UTF-8 encoder writes for it.
 */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    if (unit < 0x80) bytes += 1;
    else if (unit < 0x800) bytes += 2;
    else if (unit >= 0xd800 && unit <= 0xdbff && isLowSurrogate(text.charCodeAt(i + 1))) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}

function isLowSurrogate(unit: number): boolean {
  return unit >= 0xdc00 && unit <= 0xdfff;
}
