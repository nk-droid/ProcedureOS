import canonicalizeReference from 'canonicalize';
import fc from 'fast-check';
import { describe, it } from 'vitest';
import { canonicalize } from '../src/canonical-json.js';

/** S02-DR-117: every property runs over at least 10,000 generated values. */
const RUNS = 10_000;
const jsonValue = fc.jsonValue({ maxDepth: 6, stringUnit: 'binary' });

/** Seeded PRNG so a failing permutation is reproducible from the fast-check seed. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Rebuilds every object with its keys in a shuffled insertion order. */
function shuffleKeys(value: unknown, random: () => number): unknown {
  if (Array.isArray(value)) return value.map((item) => shuffleKeys(item, random));
  if (value === null || typeof value !== 'object') return value;
  const entries = Object.entries(value);
  for (let i = entries.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [entries[i], entries[j]] = [entries[j]!, entries[i]!];
  }
  // fromEntries defines own properties, so a generated "__proto__" key stays a plain key.
  return Object.fromEntries(entries.map(([key, item]) => [key, shuffleKeys(item, random)]));
}

describe('canonicalize properties', () => {
  it('agrees with the RFC 8785 reference implementation on JSON values', () => {
    fc.assert(
      fc.property(jsonValue, (value) => canonicalize(value) === canonicalizeReference(value)),
      { numRuns: RUNS },
    );
  });

  it('agrees with the reference implementation on every finite double', () => {
    fc.assert(
      fc.property(
        fc.double({ noNaN: true, noDefaultInfinity: true }),
        (value) => canonicalize(value) === canonicalizeReference(value),
      ),
      { numRuns: RUNS },
    );
  });

  it('agrees with the reference implementation on well-formed Unicode strings', () => {
    fc.assert(
      fc.property(
        fc.string({ unit: 'binary' }),
        (value) => canonicalize(value) === canonicalizeReference(value),
      ),
      { numRuns: RUNS },
    );
  });

  it('is invariant under object key permutation', () => {
    fc.assert(
      fc.property(
        jsonValue,
        fc.integer(),
        (value, seed) => canonicalize(shuffleKeys(value, mulberry32(seed))) === canonicalize(value),
      ),
      { numRuns: RUNS },
    );
  });

  it('is idempotent through a parse round trip', () => {
    fc.assert(
      fc.property(jsonValue, (value) => {
        const once = canonicalize(value);
        return canonicalize(JSON.parse(once)) === once;
      }),
      { numRuns: RUNS },
    );
  });
});
