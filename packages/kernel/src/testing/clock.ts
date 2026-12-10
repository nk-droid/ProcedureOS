import { formatInstant, parseInstant } from '@procedureos/contracts';
import type { Clock, Instant } from '@procedureos/contracts';

const toMs = (at: Instant | string): number => {
  const parsed = parseInstant(at);
  if (!parsed.ok) throw new TypeError(`not an instant: ${at}`);
  return Date.parse(parsed.value);
};

/** Test clock that returns the same instant until moved explicitly. */
export class FixedClock implements Clock {
  #ms: number;

  constructor(at: Instant | string = '2026-12-10T12:00:00.000Z') {
    this.#ms = toMs(at);
  }

  now(): Instant {
    return formatInstant(new Date(this.#ms));
  }

  set(at: Instant | string): void {
    this.#ms = toMs(at);
  }

  advance(ms: number): Instant {
    this.#ms += ms;
    return this.now();
  }
}

/** Test clock whose every read is `stepMs` later than the previous one. */
export class SteppingClock implements Clock {
  #ms: number;
  readonly #stepMs: number;

  constructor(start: Instant | string = '2026-12-10T12:00:00.000Z', stepMs = 1) {
    this.#ms = toMs(start);
    this.#stepMs = stepMs;
  }

  now(): Instant {
    const at = formatInstant(new Date(this.#ms));
    this.#ms += this.#stepMs;
    return at;
  }
}
