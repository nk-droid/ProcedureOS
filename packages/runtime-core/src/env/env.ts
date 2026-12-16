import { parseInstant } from '@procedureos/contracts';
import type { IdPrefix, Instant, PrefixedId } from '@procedureos/contracts';
import { DEFAULT_MAX_AUTO_TRANSITIONS } from '../types/env.js';
import type { IdSource, RuntimeEnv, RuntimeEvaluator } from '../types/env.js';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

function encode(value: bigint, length: number): string {
  let out = '';
  let rest = value;
  for (let i = 0; i < length; i++) {
    out = CROCKFORD.charAt(Number(rest % 32n)) + out;
    rest /= 32n;
  }
  return out;
}

/** Largest ULID time component: 48 bits. */
const MAX_TIME = (1n << 48n) - 1n;

/**
 * A deterministic ID source (S10 design §5.5.1): `<prefix>_<ULID>` whose time part is `epochMs`
 * and whose random part counts up from `seed`, so IDs are valid, strictly increasing and depend
 * only on `(epochMs, seed)` and call order. S09's sandbox runner and tests use it; the control
 * plane passes IDs from the kernel generator instead.
 */
export function sequentialIdSource(options: { epochMs: number; seed?: number }): IdSource {
  const time = BigInt(Math.trunc(options.epochMs));
  if (time < 0n || time > MAX_TIME) throw new RangeError('epochMs must fit in 48 bits');
  let counter = BigInt(Math.trunc(options.seed ?? 0)) << 16n;
  const timePart = encode(time, 10);
  return {
    next<P extends IdPrefix>(prefix: P): PrefixedId<P> {
      counter += 1n;
      return `${prefix}_${timePart}${encode(counter, 16)}` as PrefixedId<P>;
    },
  };
}

/** An ID source that replays a fixed list, e.g. IDs the shell drew from the kernel generator. */
export function listIdSource(ids: readonly string[]): IdSource {
  let index = 0;
  return {
    next<P extends IdPrefix>(prefix: P): PrefixedId<P> {
      const id = ids[index];
      if (id?.startsWith(`${prefix}_`) !== true) {
        throw new RangeError(`ID ${String(index)} is not a ${prefix}_ id`);
      }
      index += 1;
      return id as PrefixedId<P>;
    },
  };
}

/** Builds a validated environment; `maxAutoTransitions` defaults to 200 (S10-DR-082). */
export function createRuntimeEnv(input: {
  now: string;
  ids: IdSource;
  evaluator: RuntimeEvaluator;
  maxAutoTransitions?: number;
}): RuntimeEnv {
  const now = parseInstant(input.now);
  if (!now.ok) throw new RangeError(`now is not a canonical instant (${now.reason})`);
  const max = input.maxAutoTransitions ?? DEFAULT_MAX_AUTO_TRANSITIONS;
  if (!Number.isInteger(max) || max < 1 || max > DEFAULT_MAX_AUTO_TRANSITIONS) {
    throw new RangeError(`maxAutoTransitions must be 1–${String(DEFAULT_MAX_AUTO_TRANSITIONS)}`);
  }
  return {
    now: now.value satisfies Instant,
    ids: input.ids,
    evaluator: input.evaluator,
    maxAutoTransitions: max,
  };
}
