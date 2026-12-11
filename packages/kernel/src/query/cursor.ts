import { createHmac, timingSafeEqual } from 'node:crypto';
import { canonicalize, sha256Canonical, sha256Of } from '@procedureos/contracts';
import type { Clock, TrustedContext } from '@procedureos/contracts';
import type { Secret } from '../config/secret.js';
import { principalKey } from '../idempotency/principal-key.js';

/** Cursors older than this are refused (S02-DR-036). */
export const CURSOR_TTL_SECONDS = 24 * 60 * 60;

/** A sort-key value; sort keys are NOT NULL scalars. */
export type CursorValue = string | number | boolean;

/** `CURSOR_HMAC_KEYS`: the current key first, then at most one previous key. */
export type CursorKey = { readonly kid: string; readonly key: Uint8Array };

export type CursorProblem = 'CURSOR_INVALID' | 'CURSOR_MISMATCH' | 'CURSOR_EXPIRED';

/** A cursor the caller may not use; the query bus reports it at `page.cursor`. */
export class CursorError extends Error {
  readonly problem: CursorProblem;

  constructor(problem: CursorProblem) {
    super(`cursor refused: ${problem}`);
    this.name = 'CursorError';
    this.problem = problem;
  }
}

/** What a cursor is bound to: the query, tenant, principal and params that produced it. */
export type CursorBinding = {
  readonly query: string;
  readonly ctx: Pick<TrustedContext, 'tenantId' | 'principal'>;
  /** The request params after identity-field stripping. */
  readonly params: unknown;
};

type Payload = {
  readonly v: 1;
  readonly kid: string;
  readonly q: string;
  readonly t: string;
  readonly p: string;
  readonly f: string;
  readonly k: readonly CursorValue[];
  readonly iat: number;
};

const SEGMENT = /^[A-Za-z0-9_-]+$/;

const isCursorValue = (value: unknown): value is CursorValue =>
  typeof value === 'string' ||
  typeof value === 'boolean' ||
  (typeof value === 'number' && Number.isFinite(value));

function isPayload(value: unknown): value is Payload {
  if (typeof value !== 'object' || value === null) return false;
  const p = value as Record<string, unknown>;
  return (
    p['v'] === 1 &&
    typeof p['kid'] === 'string' &&
    typeof p['q'] === 'string' &&
    typeof p['t'] === 'string' &&
    typeof p['p'] === 'string' &&
    typeof p['f'] === 'string' &&
    Array.isArray(p['k']) &&
    p['k'].every(isCursorValue) &&
    Number.isInteger(p['iat'])
  );
}

/**
 * Opaque, signed keyset cursors (S02-DR-036, design §5.6):
 * `base64url(JCS(payload)) + "." + base64url(HMAC-SHA256(key[kid], body))`. The payload binds the
 * query, tenant, a principal hash and a params hash, so a cursor cannot be replayed elsewhere.
 */
export class CursorCodec {
  readonly #keys: readonly CursorKey[];
  readonly #clock: Clock;

  constructor(keys: Secret<readonly CursorKey[]>, clock: Clock) {
    const revealed = keys.reveal();
    if (revealed.length === 0 || revealed.length > 2) {
      throw new RangeError('cursor keys: the current key and at most one previous key');
    }
    this.#keys = revealed;
    this.#clock = clock;
  }

  /** A cursor that resumes after the row whose sort-key tuple is `after`. */
  encode(binding: CursorBinding, after: readonly CursorValue[]): string {
    const [current] = this.#keys;
    if (current === undefined) throw new RangeError('no cursor key');
    const payload: Payload = {
      v: 1,
      kid: current.kid,
      ...this.#bound(binding),
      k: after,
      iat: this.#nowSeconds(),
    };
    const body = Buffer.from(canonicalize(payload), 'utf8').toString('base64url');
    return `${body}.${this.#mac(current.key, body).toString('base64url')}`;
  }

  /**
   * The sort-key tuple to resume after. Throws {@link CursorError}: malformed or forged →
   * `CURSOR_INVALID`; another query, tenant, principal or params → `CURSOR_MISMATCH`; a retired key
   * or older than 24 h → `CURSOR_EXPIRED`.
   */
  decode(cursor: string, binding: CursorBinding): readonly CursorValue[] {
    const parts = cursor.split('.');
    const [body, mac] = parts;
    if (
      parts.length !== 2 ||
      body === undefined ||
      mac === undefined ||
      !SEGMENT.test(body) ||
      !SEGMENT.test(mac)
    ) {
      throw new CursorError('CURSOR_INVALID');
    }
    let payload: unknown;
    try {
      payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    } catch {
      throw new CursorError('CURSOR_INVALID');
    }
    if (!isPayload(payload)) throw new CursorError('CURSOR_INVALID');
    const key = this.#keys.find((k) => k.kid === payload.kid);
    if (key === undefined) throw new CursorError('CURSOR_EXPIRED');
    const expected = this.#mac(key.key, body);
    const given = Buffer.from(mac, 'base64url');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw new CursorError('CURSOR_INVALID');
    }
    const bound = this.#bound(binding);
    if (
      payload.q !== bound.q ||
      payload.t !== bound.t ||
      payload.p !== bound.p ||
      payload.f !== bound.f
    ) {
      throw new CursorError('CURSOR_MISMATCH');
    }
    if (this.#nowSeconds() - payload.iat > CURSOR_TTL_SECONDS) {
      throw new CursorError('CURSOR_EXPIRED');
    }
    return payload.k;
  }

  #bound(binding: CursorBinding): Pick<Payload, 'q' | 't' | 'p' | 'f'> {
    return {
      q: binding.query,
      t: binding.ctx.tenantId,
      p: sha256Of(principalKey(binding.ctx.principal)),
      f: sha256Canonical(binding.params),
    };
  }

  #mac(key: Uint8Array, body: string): Buffer {
    return createHmac('sha256', key).update(body, 'utf8').digest();
  }

  #nowSeconds(): number {
    return Math.floor(Date.parse(this.#clock.now()) / 1000);
  }
}
