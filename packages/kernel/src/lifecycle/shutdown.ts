import { performance } from 'node:perf_hooks';
import { KernelInvariantError } from '../errors/invariant.js';

/**
 * Graceful shutdown of the api and worker processes (S02 design §5.12; S02-DR-092). The first
 * SIGTERM or SIGINT turns readiness false at once ({@link GracefulShutdown.accepting}), then runs
 * the process's steps in order (stop accepting work, let in-flight work finish within its grace,
 * close the pools) and exits 0, or 1 if a step failed. A second signal exits 1 immediately: jobs
 * still locked are recovered by the sweeper. A deadline bounds the whole sequence below the
 * orchestrator's kill timeout.
 */

export const SHUTDOWN_SIGNALS = ['SIGTERM', 'SIGINT'] as const;
export type ShutdownSignal = (typeof SHUTDOWN_SIGNALS)[number];

/** One phase of the sequence; a failure is reported and the next steps still run. */
export type ShutdownStep = { readonly name: string; run(): Promise<void> };

export type ShutdownEvent =
  | { readonly type: 'started'; readonly signal: ShutdownSignal }
  | { readonly type: 'step_failed'; readonly step: string; readonly errorName: string }
  | {
      readonly type: 'completed';
      readonly signal: ShutdownSignal;
      readonly durationMs: number;
      readonly exitCode: 0 | 1;
    }
  | { readonly type: 'forced'; readonly signal: ShutdownSignal }
  | {
      readonly type: 'deadline_exceeded';
      readonly signal: ShutdownSignal;
      /** The step still running. */
      readonly step: string;
      readonly durationMs: number;
    };

export type GracefulShutdownOptions = {
  readonly steps: readonly ShutdownStep[];
  /** Ends the process: `process.exit` outside tests. */
  readonly exit: (code: 0 | 1) => void;
  /** The sequence exits 1 once this has passed since the first signal. */
  readonly deadlineMs: number;
  /** Telemetry: the `worker.shutdown` / `process.shutdown` logs. */
  readonly onEvent?: (event: ShutdownEvent) => void;
};

/** Where signals come from: `process` outside tests. */
export type SignalSource = {
  on(signal: ShutdownSignal, listener: () => void): unknown;
};

export class GracefulShutdown {
  readonly #options: GracefulShutdownOptions;
  #signal: ShutdownSignal | undefined;
  #step = '';
  #exited = false;
  #done: Promise<void> | undefined;

  constructor(options: GracefulShutdownOptions) {
    if (!Number.isInteger(options.deadlineMs) || options.deadlineMs < 1) {
      throw new KernelInvariantError(
        'lifecycle.invalid_deadline',
        'deadlineMs must be a positive integer',
      );
    }
    this.#options = options;
  }

  /** `false` from the first signal on: readiness fails while the process drains. */
  get accepting(): boolean {
    return this.#signal === undefined;
  }

  /** Resolves when the sequence has run (before the process exits); `undefined` before a signal. */
  get done(): Promise<void> | undefined {
    return this.#done;
  }

  /** Handles {@link SHUTDOWN_SIGNALS} from `source`. */
  listen(source: SignalSource): this {
    for (const signal of SHUTDOWN_SIGNALS) {
      source.on(signal, () => {
        this.trigger(signal);
      });
    }
    return this;
  }

  /** What a signal does; the first starts the sequence, any later one exits 1 at once. */
  trigger(signal: ShutdownSignal): void {
    if (this.#signal !== undefined) {
      this.#emit({ type: 'forced', signal });
      this.#exit(1);
      return;
    }
    this.#signal = signal;
    this.#emit({ type: 'started', signal });
    this.#done = this.#run(signal);
  }

  async #run(signal: ShutdownSignal): Promise<void> {
    const started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);
    // Kept referenced: a step that hangs without I/O must not let the process exit 0 by itself.
    const deadline = setTimeout(() => {
      this.#emit({ type: 'deadline_exceeded', signal, step: this.#step, durationMs: elapsed() });
      this.#exit(1);
    }, this.#options.deadlineMs);
    let failed = false;
    for (const step of this.#options.steps) {
      this.#step = step.name;
      try {
        await step.run();
      } catch (error) {
        failed = true;
        const errorName = error instanceof Error ? error.name : typeof error;
        this.#emit({ type: 'step_failed', step: step.name, errorName });
      }
    }
    clearTimeout(deadline);
    const exitCode = failed ? 1 : 0;
    this.#emit({ type: 'completed', signal, durationMs: elapsed(), exitCode });
    this.#exit(exitCode);
  }

  #exit(code: 0 | 1): void {
    if (this.#exited) return;
    this.#exited = true;
    this.#options.exit(code);
  }

  #emit(event: ShutdownEvent): void {
    try {
      this.#options.onEvent?.(event);
    } catch {
      // Telemetry never blocks shutdown.
    }
  }
}
