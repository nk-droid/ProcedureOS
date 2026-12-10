import { formatInstant } from '@procedureos/contracts';
import type { Instant } from '@procedureos/contracts';

/** Clock port (S00 §19.4). Pure packages receive time only through this interface. */
export interface Clock {
  now(): Instant;
  nowEpochSeconds(): number;
}

export const systemClock: Clock = {
  now: () => formatInstant(new Date()),
  nowEpochSeconds: () => Math.floor(Date.now() / 1000),
};
