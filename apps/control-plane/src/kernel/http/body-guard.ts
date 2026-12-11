import { Transform } from 'node:stream';
import type { TransformCallback } from 'node:stream';
import type { FieldErrorCode } from '@procedureos/contracts';
import { DEFAULT_JSON_LIMITS, checkJson } from '@procedureos/kernel';
import type { JsonLimits, JsonPath } from '@procedureos/kernel';
import type {
  FastifyBaseLogger,
  FastifyInstance,
  FastifyRequest,
  RawReplyDefaultExpression,
  RawRequestDefaultExpression,
  RawServerDefault,
} from 'fastify';

/** Absolute body ceiling (S02-DR-141: commands may declare up to 2 MiB). */
export const BODY_CEILING_BYTES = 2 * 1024 * 1024;

/** A request body refused before any handler sees it; mapped to `VALIDATION_FAILED`. */
export class BodyRejection extends Error {
  readonly statusCode = 400;

  constructor(
    readonly fieldCode: FieldErrorCode,
    readonly path: JsonPath = [],
  ) {
    super(`body rejected: ${fieldCode}`);
    this.name = 'BodyRejection';
  }
}

export type BodyGuardOptions = {
  /** Byte limit for this request (route or command dependent), at most the ceiling. */
  readonly limitFor: (request: FastifyRequest) => number;
  readonly jsonLimitsFor?: (request: FastifyRequest) => JsonLimits;
};

/** Counts bytes as they stream in and fails as soon as the limit is passed (chunked bodies). */
class ByteLimit extends Transform {
  receivedEncodedLength = 0;

  constructor(private readonly limit: number) {
    super();
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback): void {
    this.receivedEncodedLength += chunk.length;
    if (this.receivedEncodedLength > this.limit) {
      callback(new BodyRejection('PAYLOAD_TOO_LARGE'));
      return;
    }
    callback(null, chunk);
  }
}

/**
 * Body guard (S0, S02-DR-141): JSON only, per-request size limit enforced while streaming, then
 * depth, array, string and prototype-key limits on the parsed value. Install before routes.
 */
export function installBodyGuard<L extends FastifyBaseLogger>(
  app: FastifyInstance<RawServerDefault, RawRequestDefaultExpression, RawReplyDefaultExpression, L>,
  options: BodyGuardOptions,
): void {
  app.addHook('preParsing', async (request, _reply, payload) => {
    const limit = Math.min(options.limitFor(request), BODY_CEILING_BYTES);
    const declared = Number(request.headers['content-length'] ?? Number.NaN);
    if (Number.isFinite(declared) && declared > limit) throw new BodyRejection('PAYLOAD_TOO_LARGE');
    return payload.pipe(new ByteLimit(limit));
  });

  app.removeAllContentTypeParsers();
  app.addContentTypeParser(
    'application/json',
    { parseAs: 'string', bodyLimit: BODY_CEILING_BYTES },
    (request, body, done) => {
      let value: unknown;
      try {
        value = JSON.parse(body as string) as unknown;
      } catch {
        done(new BodyRejection('INVALID_FORMAT'), undefined);
        return;
      }
      const violation = checkJson(value, options.jsonLimitsFor?.(request) ?? DEFAULT_JSON_LIMITS);
      if (violation !== null) {
        done(new BodyRejection(violation.code, violation.path), undefined);
        return;
      }
      done(null, value);
    },
  );
}
