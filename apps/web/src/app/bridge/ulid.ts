/**
 * Client ULIDs (S00 §8.1): 48-bit millisecond time + 80 random bits, uppercase Crockford base32.
 * Used for `commandId`, intent keys and `cor_` correlation IDs. Clock and randomness are injectable
 * for tests; the defaults are `Date.now` and `crypto.getRandomValues`.
 */
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const TIME_CHARS = 10;
const RANDOM_CHARS = 16;
const MAX_TIME = 2 ** 48 - 1;

export type UlidSource = {
  readonly now: () => number;
  /** Fills the array with random bytes. */
  readonly random: (bytes: Uint8Array<ArrayBuffer>) => void;
};

export const defaultUlidSource: UlidSource = {
  now: () => Date.now(),
  random: (bytes) => {
    crypto.getRandomValues(bytes);
  },
};

export function ulid(source: UlidSource = defaultUlidSource): string {
  let time = Math.floor(source.now());
  if (!Number.isFinite(time) || time < 0 || time > MAX_TIME) {
    throw new RangeError('ULID time out of range');
  }
  let out = '';
  for (let i = 0; i < TIME_CHARS; i += 1) {
    out = CROCKFORD.charAt(time % 32) + out;
    time = Math.floor(time / 32);
  }
  const bytes = new Uint8Array(RANDOM_CHARS);
  source.random(bytes);
  for (const byte of bytes) out += CROCKFORD.charAt(byte % 32);
  return out;
}
