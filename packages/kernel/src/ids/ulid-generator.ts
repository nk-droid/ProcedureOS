import { randomBytes } from 'node:crypto';
import { isIdPrefix, parseInstant } from '@procedureos/contracts';
import type { IdGenerator, IdPrefix, Instant, PrefixedId } from '@procedureos/contracts';

/** Crockford base32, the ULID alphabet; ASCII order equals numeric order. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const MAX_TIME_MS = 2 ** 48 - 1;
const RANDOM_BYTES = 10;

export type UlidGeneratorOptions = {
  /** Wall-clock source in epoch milliseconds; `Date.now` when omitted. */
  readonly nowMs?: () => number;
  /** Source of 10 random bytes; `crypto.randomBytes` when omitted. */
  readonly random?: (size: number) => Uint8Array;
};

/**
 * Monotonic prefixed ULIDs (S02-DR-114). One instance per process: IDs from `next` are strictly
 * increasing even when the wall clock stalls or regresses. Within one millisecond the random part
 * is incremented; if it overflows, the timestamp moves 1 ms ahead (the logical equivalent of
 * waiting for the next millisecond).
 */
export class UlidGenerator implements IdGenerator {
  readonly #nowMs: () => number;
  readonly #random: (size: number) => Uint8Array;
  #lastMs = -1;
  #lastRandom: Uint8Array = new Uint8Array(RANDOM_BYTES);

  constructor(options: UlidGeneratorOptions = {}) {
    this.#nowMs = options.nowMs ?? Date.now;
    this.#random = options.random ?? randomBytes;
  }

  next<P extends IdPrefix>(prefix: P): PrefixedId<P> {
    checkPrefix(prefix);
    let ms = Math.max(this.#nowMs(), this.#lastMs);
    let random: Uint8Array;
    if (ms === this.#lastMs) {
      const incremented = increment(this.#lastRandom);
      if (incremented === null) {
        ms += 1;
        random = this.#fresh();
      } else {
        random = incremented;
      }
    } else {
      random = this.#fresh();
    }
    this.#remember(ms, random);
    return `${prefix}_${encode(ms, random)}`;
  }

  /**
   * An ID whose ULID timestamp is exactly `at`. Monotonic with `next` when `at` is the latest
   * millisecond issued; IDs for earlier instants are unique but sort before later ones.
   */
  nextAt<P extends IdPrefix>(prefix: P, at: Instant): PrefixedId<P> {
    checkPrefix(prefix);
    const parsed = parseInstant(at);
    if (!parsed.ok) throw new TypeError('nextAt requires an Instant');
    const ms = Date.parse(parsed.value);
    let random: Uint8Array;
    if (ms === this.#lastMs) {
      const incremented = increment(this.#lastRandom);
      if (incremented === null) throw new RangeError('ULID random space exhausted for instant');
      random = incremented;
      this.#remember(ms, random);
    } else {
      random = this.#fresh();
      if (ms > this.#lastMs) this.#remember(ms, random);
    }
    return `${prefix}_${encode(ms, random)}`;
  }

  #fresh(): Uint8Array {
    const bytes = this.#random(RANDOM_BYTES);
    if (bytes.length !== RANDOM_BYTES) throw new RangeError('random source returned wrong size');
    return Uint8Array.from(bytes);
  }

  #remember(ms: number, random: Uint8Array): void {
    this.#lastMs = ms;
    this.#lastRandom = random;
  }
}

/** Decodes the millisecond timestamp of a bare ULID. */
export function ulidTime(ulid: string): number {
  let ms = 0;
  for (const char of ulid.slice(0, 10)) {
    const digit = ALPHABET.indexOf(char);
    if (digit < 0) throw new TypeError('not a ULID');
    ms = ms * 32 + digit;
  }
  return ms;
}

function checkPrefix(prefix: string): void {
  if (!isIdPrefix(prefix)) throw new TypeError('unknown ID prefix');
}

/** Big-endian +1; `null` on overflow. */
function increment(bytes: Uint8Array): Uint8Array | null {
  const out = Uint8Array.from(bytes);
  for (let i = out.length - 1; i >= 0; i -= 1) {
    const byte = out[i] ?? 0;
    if (byte < 0xff) {
      out[i] = byte + 1;
      return out;
    }
    out[i] = 0;
  }
  return null;
}

function encode(ms: number, random: Uint8Array): string {
  if (!Number.isInteger(ms) || ms < 0 || ms > MAX_TIME_MS) {
    throw new RangeError('ULID timestamp out of range');
  }
  let time = '';
  let t = ms;
  for (let i = 0; i < 10; i += 1) {
    const digit = t % 32;
    time = ALPHABET.charAt(digit) + time;
    t = (t - digit) / 32;
  }
  let rand = '';
  let buffer = 0;
  let bits = 0;
  for (const byte of random) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      rand += ALPHABET.charAt((buffer >> bits) & 31);
    }
    buffer &= (1 << bits) - 1;
  }
  return time + rand;
}
