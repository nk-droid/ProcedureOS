import { performance } from 'node:perf_hooks';
import type { AdmissionProgress } from './admission.js';
import type { ResolvedResource } from './define-command.js';
import type { PipelineStage } from './rejection.js';

/** Milliseconds spent in each stage a command reached, for `pos_command_stage_duration_seconds`. */
export type StageDurations = Readonly<Partial<Record<PipelineStage, number>>>;

/**
 * The command's {@link AdmissionProgress}, timing each stage as `stage` moves on: a stage entered
 * twice (S7 on a transaction retry) accumulates. {@link finish} closes the stage running.
 */
export class StageTimer implements AdmissionProgress {
  resource: ResolvedResource | undefined = undefined;
  #stage: PipelineStage;
  #since: number;
  readonly #durations: Partial<Record<PipelineStage, number>> = {};
  readonly #now: () => number;

  constructor(stage: PipelineStage, now: () => number = () => performance.now()) {
    this.#stage = stage;
    this.#now = now;
    this.#since = now();
  }

  get stage(): PipelineStage {
    return this.#stage;
  }

  set stage(next: PipelineStage) {
    this.#lap();
    this.#stage = next;
  }

  /** The durations so far, the running stage included. */
  finish(): StageDurations {
    this.#lap();
    return { ...this.#durations };
  }

  #lap(): void {
    const now = this.#now();
    this.#durations[this.#stage] = (this.#durations[this.#stage] ?? 0) + (now - this.#since);
    this.#since = now;
  }
}
