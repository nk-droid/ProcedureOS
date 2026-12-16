import type { BlockReasonCode, RuntimeTypedValue } from '@procedureos/contracts';
import { INPUTS_ROOT } from '../decision/inputs.js';
import { currentStep } from '../graph/tokens.js';
import { nodeById } from '../ir/adapter.js';
import { isTerminalExecutionState } from '../machine/execution.js';
import { deriveExecutionState } from '../machine/derive.js';
import type { Effect, ReduceOk, RuntimeEventDraft, RuntimeRejection } from '../types/effects.js';
import type { RuntimeEnv } from '../types/env.js';
import type { RuntimeIr, RuntimeNode } from '../types/ir-view.js';
import type {
  ExecObligation,
  ExecRun,
  ExecState,
  ExecStep,
  ExecVariable,
  StepId,
} from '../types/state.js';

/*
 * The working set of one reduction (T10-014). The reducer never mutates its input: it copies the
 * state into a `Work`, replaces whole rows as it goes and logs a step or obligation event for each
 * status change. `finish` bumps revisions once per reduction (the persist writer increments the
 * row revision once per write), derives the run state and adds the run-level events.
 */

/** Route and outcome values events may carry (`zRuntimeRouteValue`). */
const ROUTE_VALUE = /^[A-Za-z][A-Za-z0-9_]*$/;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export const reject = (code: RuntimeRejection['code'], detail?: string): RuntimeRejection =>
  detail === undefined ? { code } : { code, detail };

export class Work {
  readonly ir: RuntimeIr;
  readonly env: RuntimeEnv;
  readonly before: ExecState;
  readonly nodes: ReadonlyMap<string, RuntimeNode>;
  /** The obligation revision this reduction commits as when any obligation changes. */
  readonly nextObligationRevision: number;
  run: ExecRun;
  obligations: ExecObligation[];
  variables: Record<string, ExecVariable>;
  readonly effects: Effect[] = [];
  readonly events: RuntimeEventDraft[] = [];
  /** Auto-transitions applied so far (S10-DR-082 budget). */
  auto = 0;
  #steps: ExecStep[];
  readonly #stepIndex = new Map<StepId, number>();

  constructor(ir: RuntimeIr, env: RuntimeEnv, before: ExecState) {
    this.ir = ir;
    this.env = env;
    this.before = before;
    this.nodes = nodeById(ir);
    this.nextObligationRevision = before.run.revisions.obligation + 1;
    this.run = before.run;
    this.#steps = [...before.steps];
    this.#steps.forEach((step, i) => this.#stepIndex.set(step.stepId, i));
    this.obligations = [...before.obligations];
    this.variables = { ...before.variables };
  }

  get steps(): readonly ExecStep[] {
    return this.#steps;
  }

  get now() {
    return this.env.now;
  }

  node(nodeId: string): RuntimeNode | undefined {
    return this.nodes.get(nodeId);
  }

  step(stepId: StepId): ExecStep | undefined {
    const at = this.#stepIndex.get(stepId);
    return at === undefined ? undefined : this.#steps[at];
  }

  current(nodeId: string, tokenKey?: string): ExecStep | undefined {
    return currentStep(this.#steps, nodeId, tokenKey);
  }

  /** Replaces (or adds) a step row; a state change logs `StepStateChanged`. */
  putStep(next: ExecStep, reasonCode?: string): void {
    const at = this.#stepIndex.get(next.stepId);
    const prior = at === undefined ? undefined : this.#steps[at];
    if (at === undefined) {
      this.#stepIndex.set(next.stepId, this.#steps.length);
      this.#steps.push(next);
    } else {
      this.#steps[at] = next;
    }
    if (prior === undefined || prior.state === next.state) return;
    this.events.push({
      type: 'StepStateChanged',
      data: {
        stepId: next.stepId,
        runId: this.run.runId,
        nodeId: next.nodeId,
        nodeType: next.nodeType,
        from: prior.state,
        to: next.state,
        ...(reasonCode === undefined ? {} : { reasonCode }),
        ...(next.outcome !== null && ROUTE_VALUE.test(next.outcome)
          ? { outcome: next.outcome }
          : {}),
        attempt: next.attempt,
        activationKind: next.activationKind,
        exceptionPath: next.exceptionPath,
      },
    });
  }

  /** Replaces (or adds) an obligation row; a status change logs `ObligationStatusChanged`. */
  putObligation(next: ExecObligation, reason: string): void {
    const at = this.obligations.findIndex((o) => o.obligationId === next.obligationId);
    const prior = at === -1 ? undefined : this.obligations[at];
    if (at === -1) this.obligations.push(next);
    else this.obligations[at] = next;
    if (prior?.status === next.status) return;
    this.events.push({
      type: 'ObligationStatusChanged',
      data: {
        obligationId: next.obligationId,
        runId: this.run.runId,
        key: next.key,
        lifecycle: next.lifecycle,
        from: prior?.status ?? null,
        to: next.status,
        reason,
      },
    });
  }

  /** Expression bindings from the run variables: `inputs.x` binds root `inputs`, field `x`. */
  bindings(): ReadonlyMap<string, RuntimeTypedValue> {
    const roots = new Map<string, Record<string, RuntimeTypedValue>>();
    roots.set(
      INPUTS_ROOT,
      Object.fromEntries(this.ir.inputs.map((decl) => [decl.name, { t: 'null' } as const])),
    );
    for (const variable of Object.values(this.variables)) {
      const dot = variable.key.indexOf('.');
      if (dot <= 0) continue;
      const root = variable.key.slice(0, dot);
      const fields = roots.get(root) ?? {};
      fields[variable.key.slice(dot + 1)] = variable.value ?? { t: 'null' };
      roots.set(root, fields);
    }
    // Node outputs as the PDL reads them: `nodes.<id>.output.<name>`.
    const outputs = new Map<string, Record<string, RuntimeTypedValue>>();
    for (const variable of Object.values(this.variables)) {
      if (variable.source !== 'NODE_OUTPUT') continue;
      const dot = variable.key.indexOf('.');
      if (dot <= 0) continue;
      const output = outputs.get(variable.key.slice(0, dot)) ?? {};
      output[variable.key.slice(dot + 1)] = variable.value ?? { t: 'null' };
      outputs.set(variable.key.slice(0, dot), output);
    }
    if (outputs.size > 0 && !roots.has('nodes')) {
      const nodes: Record<string, RuntimeTypedValue> = {};
      for (const [nodeId, output] of outputs) {
        nodes[nodeId] = { t: 'object', v: { output: { t: 'object', v: output } } };
      }
      roots.set('nodes', nodes);
    }
    return new Map([...roots].map(([root, v]) => [root, { t: 'object', v }]));
  }

  finish(): ReduceOk {
    // Rows are replaced, never edited, so an untouched row is the same object.
    const priorSteps = new Map(this.before.steps.map((s) => [s.stepId, s]));
    let stepsChanged = this.#steps.length !== this.before.steps.length;
    const steps = this.#steps.map((step) => {
      const prior = priorSteps.get(step.stepId);
      if (prior === undefined || prior === step || same(prior, step)) return step;
      stepsChanged = true;
      return { ...step, revision: prior.revision + 1 };
    });
    let run = this.run;
    const obligationsChanged =
      this.obligations.length !== this.before.obligations.length ||
      this.obligations.some((o, i) => o !== this.before.obligations[i])
        ? !same(this.before.obligations, this.obligations)
        : false;
    if (obligationsChanged) {
      run = { ...run, revisions: { ...run.revisions, obligation: this.nextObligationRevision } };
    }
    if (!isTerminalExecutionState(run.state)) {
      run = { ...run, state: deriveExecutionState(run, steps) };
    }
    const variablesChanged = Object.entries(this.variables).some(
      ([key, v]) => this.before.variables[key] !== v,
    );
    const changed =
      stepsChanged || obligationsChanged || variablesChanged || !same(this.before.run, run);
    if (changed) {
      run = {
        ...run,
        revisions: { ...run.revisions, execution: this.before.run.revisions.execution + 1 },
      };
    }
    const events = [...this.events];
    const from = this.before.run.state;
    if (from !== run.state) {
      events.push({
        type: 'ExecutionStateChanged',
        data: { runId: run.runId, from, to: run.state, blockReasonCodes: blockCodes(run, steps) },
      });
      if (isTerminalExecutionState(run.state) && run.terminal !== null) {
        const ack = run.finalDecisionAck;
        events.push({
          type: 'ExecutionCompleted',
          data: {
            runId: run.runId,
            state: run.state,
            terminalOutcome: run.terminal.outcome,
            ...(ack === null
              ? {}
              : {
                  finalDecisionAck: {
                    qualificationRecordId: ack.qualificationRecordId,
                    status: ack.status,
                  },
                }),
          },
        });
      }
    }
    return {
      ok: true,
      state: { run, steps, obligations: this.obligations, variables: this.variables },
      effects: this.effects,
      events,
      audits: [],
    };
  }
}

/** Run-level and step-level block codes, once each, in first-seen order. */
function blockCodes(run: ExecRun, steps: readonly ExecStep[]): BlockReasonCode[] {
  const codes = new Set<BlockReasonCode>(run.blockReasons.map((r) => r.code));
  for (const step of steps) {
    if (step.state === 'BLOCKED') for (const r of step.blockReasons) codes.add(r.code);
  }
  return [...codes];
}
