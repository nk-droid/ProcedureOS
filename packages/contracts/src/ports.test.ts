import { describe, expectTypeOf, it } from 'vitest';
import type { PrefixedId } from './ids.js';
import type { Clock, IdGenerator, Tx } from './ports.js';
import type { Instant } from './time.js';

describe('kernel ports', () => {
  it('keeps transactions opaque', () => {
    expectTypeOf<{ query: () => void }>().not.toExtend<Tx>();
    expectTypeOf<keyof Tx>().not.toBeString();
  });

  it('returns branded instants from the clock', () => {
    expectTypeOf<ReturnType<Clock['now']>>().toEqualTypeOf<Instant>();
  });

  it('types generated ids by prefix', () => {
    // Type-level only: the body is checked by tsc and never executed.
    const check = (ids: IdGenerator, at: Instant): void => {
      expectTypeOf(ids.next('tnt')).toEqualTypeOf<PrefixedId<'tnt'>>();
      expectTypeOf(ids.nextAt('cor', at)).toEqualTypeOf<PrefixedId<'cor'>>();
      // @ts-expect-error unknown prefixes are rejected
      ids.next('nope');
    };
    expectTypeOf(check).toBeFunction();
  });
});
