/**
 * Upstream response parsing (design §5.2 "Zod parse"). The core only needs a `safeParse`, so a
 * Zod schema fits without this package depending on Zod.
 */

export type ResponseSchema<T> = {
  safeParse(
    input: unknown,
  ): { readonly success: true; readonly data: T } | { readonly success: false };
};

export type DecodedBody = { readonly ok: true; readonly value: unknown } | { readonly ok: false };

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });

/** Strict UTF-8 JSON; an empty body decodes to `undefined` (e.g. 204). Never throws. */
export function decodeJsonBody(bytes: Uint8Array): DecodedBody {
  if (bytes.byteLength === 0) return { ok: true, value: undefined };
  try {
    return { ok: true, value: JSON.parse(decoder.decode(bytes)) as unknown };
  } catch {
    return { ok: false };
  }
}
