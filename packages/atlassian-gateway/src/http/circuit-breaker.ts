import type { Clock } from '@procedureos/contracts';
import { nowMs } from './scheduler.js';

/**
 * Circuit breaker per (tenant, product) (S15-DR-024): opens after 5 consecutive 5xx/timeout
 * failures within 60 s, fails fast for 30 s, then lets exactly one half-open probe through.
 */

export type BreakerConfig = {
  readonly failureThreshold: number;
  readonly windowMs: number;
  readonly openMs: number;
};

export const DEFAULT_BREAKER: BreakerConfig = Object.freeze({
  failureThreshold: 5,
  windowMs: 60_000,
  openMs: 30_000,
});

export type BreakerState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

/**
 * How an admitted attempt ended for the breaker. `FAILURE`: 5xx, timeout or network error.
 * `SUCCESS`: the upstream answered. `NEUTRAL`: nothing learned (e.g. abandoned before sending).
 */
export type BreakerOutcome = 'SUCCESS' | 'FAILURE' | 'NEUTRAL';

/** Admission for one attempt; only its first `record` counts. */
export type BreakerPermit = {
  readonly probe: boolean;
  record(outcome: BreakerOutcome): void;
};

export type BreakerTransition = {
  readonly key: string;
  readonly from: BreakerState;
  readonly to: BreakerState;
};

type Circuit = {
  state: BreakerState;
  /** Times of the current run of consecutive failures, oldest first. */
  failures: number[];
  openedAtMs: number;
  probeInFlight: boolean;
  /** Bumped on every transition so late results from an earlier state are ignored. */
  generation: number;
};

export class CircuitBreaker {
  readonly #clock: Clock;
  readonly #config: BreakerConfig;
  readonly #onTransition: ((transition: BreakerTransition) => void) | undefined;
  readonly #circuits = new Map<string, Circuit>();

  constructor(
    clock: Clock,
    config: BreakerConfig = DEFAULT_BREAKER,
    onTransition?: (transition: BreakerTransition) => void,
  ) {
    if (!(config.failureThreshold >= 1) || !(config.windowMs > 0) || !(config.openMs > 0)) {
      throw new RangeError('breaker needs failureThreshold >= 1, windowMs > 0 and openMs > 0');
    }
    this.#clock = clock;
    this.#config = Object.freeze({ ...config });
    this.#onTransition = onTransition;
  }

  /** Current state, moving an expired `OPEN` circuit to `HALF_OPEN` first. */
  state(key: string): BreakerState {
    const circuit = this.#circuits.get(key);
    if (circuit === undefined) return 'CLOSED';
    this.#expireOpen(key, circuit, nowMs(this.#clock));
    return circuit.state;
  }

  /** A permit to send, or `null` to fail fast (open, or a half-open probe already in flight). */
  tryAcquire(key: string): BreakerPermit | null {
    const circuit = this.#circuit(key);
    this.#expireOpen(key, circuit, nowMs(this.#clock));
    if (circuit.state === 'OPEN') return null;
    if (circuit.state === 'HALF_OPEN') {
      if (circuit.probeInFlight) return null;
      circuit.probeInFlight = true;
      return this.#permit(key, circuit, true);
    }
    return this.#permit(key, circuit, false);
  }

  #permit(key: string, circuit: Circuit, probe: boolean): BreakerPermit {
    const generation = circuit.generation;
    let recorded = false;
    return {
      probe,
      record: (outcome) => {
        if (recorded) return;
        recorded = true;
        if (circuit.generation !== generation) return;
        if (probe) this.#recordProbe(key, circuit, outcome);
        else this.#recordClosed(key, circuit, outcome);
      },
    };
  }

  #recordProbe(key: string, circuit: Circuit, outcome: BreakerOutcome): void {
    circuit.probeInFlight = false;
    if (outcome === 'SUCCESS') this.#transition(key, circuit, 'CLOSED');
    else if (outcome === 'FAILURE') this.#open(key, circuit, nowMs(this.#clock));
  }

  #recordClosed(key: string, circuit: Circuit, outcome: BreakerOutcome): void {
    if (outcome === 'SUCCESS') {
      circuit.failures = [];
      return;
    }
    if (outcome === 'NEUTRAL') return;
    const now = nowMs(this.#clock);
    circuit.failures = [...circuit.failures, now].filter((at) => now - at < this.#config.windowMs);
    if (circuit.failures.length >= this.#config.failureThreshold) this.#open(key, circuit, now);
  }

  #expireOpen(key: string, circuit: Circuit, now: number): void {
    if (circuit.state === 'OPEN' && now - circuit.openedAtMs >= this.#config.openMs) {
      this.#transition(key, circuit, 'HALF_OPEN');
    }
  }

  #open(key: string, circuit: Circuit, now: number): void {
    circuit.openedAtMs = now;
    this.#transition(key, circuit, 'OPEN');
  }

  #transition(key: string, circuit: Circuit, to: BreakerState): void {
    const from = circuit.state;
    circuit.state = to;
    circuit.generation += 1;
    circuit.failures = [];
    circuit.probeInFlight = false;
    if (from === to) return;
    if (to === 'CLOSED') this.#circuits.delete(key);
    try {
      this.#onTransition?.({ key, from, to });
    } catch {
      // Observability must not change breaker behavior.
    }
  }

  #circuit(key: string): Circuit {
    let circuit = this.#circuits.get(key);
    if (circuit === undefined) {
      circuit = {
        state: 'CLOSED',
        failures: [],
        openedAtMs: 0,
        probeInFlight: false,
        generation: 0,
      };
      this.#circuits.set(key, circuit);
    }
    return circuit;
  }
}
