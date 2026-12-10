/**
 * Kernel ports (S00 §15 and §19.4; S02 design §4.2). Pure types only: implementations live in
 * `@procedureos/kernel`, so pure packages receive time and IDs through these interfaces.
 */
import type { IdPrefix, PrefixedId } from './ids.js';
import type { Instant } from './time.js';

/** Time source (S02-DR-113). An instance never returns an instant earlier than a previous one. */
export interface Clock {
  now(): Instant;
}

/** Prefixed ULID source (S02-DR-114). */
export interface IdGenerator {
  /** `<prefix>_<ULID>`; IDs from one instance are strictly increasing. */
  next<P extends IdPrefix>(prefix: P): PrefixedId<P>;
  /** Same as {@link IdGenerator.next} with the ULID timestamp bound to `at`. */
  nextAt<P extends IdPrefix>(prefix: P, at: Instant): PrefixedId<P>;
}
