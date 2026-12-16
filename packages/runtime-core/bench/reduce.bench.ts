import { createRuntimeEnv, sequentialIdSource } from '../src/env/env.js';
import { reduce, startExecution } from '../src/reducer.js';
import type { RuntimeInput } from '../src/types/inputs.js';
import type { ExecState } from '../src/types/state.js';
import { chainIr } from '../test/support/generated.js';
import { BY } from '../test/support/harness.js';
import { AT, evaluator } from '../test/support/reference.js';

/*
 * `reduce` on a 500-node procedure (T10-014: p95 ≤ 5 ms). Each iteration reduces the same
 * pinned state, so the numbers are per reduction. Exits non-zero when a p95 misses the target.
 */

const ITERATIONS = 500;
const P95_BUDGET_MS = 5;

const ir = chainIr(500);
const env = () =>
  createRuntimeEnv({ now: AT, ids: sequentialIdSource({ epochMs: Date.parse(AT) }), evaluator });

function must(result: ReturnType<typeof reduce>): ExecState {
  if (!result.ok) throw new Error(JSON.stringify(result.rejection));
  return result.state;
}

const started = must(
  startExecution(
    ir,
    {
      runId: 'run_01JF0000000000000000000001',
      procedureId: 'prc_01JF0000000000000000000001',
      procedureVersionId: 'pv_01JF0000000000000000000001',
      versionLabel: '1.0.0',
      dataOrigin: 'SYNTHETIC',
      initiatedBy: BY,
      scopeVersionId: null,
      inputs: {},
      guards: {
        authorized: true,
        inputsValid: true,
        eligibleVersion: true,
        startHoldActive: false,
      },
    },
    env(),
  ),
);
const decide: RuntimeInput = {
  kind: 'APPLY_DECISION',
  decision: {
    decisionId: 'dec_01JF0000000000000000000001',
    route: 'A',
    matchedRuleIds: [],
    permittedDispositions: [],
    activatedObligations: [],
    scopeVersionId: null,
    snapshotId: null,
  },
  checkpointKind: 'RUN_START',
};
const running = must(reduce(ir, started, decide, env()));
const first = running.steps.find((s) => s.state === 'READY');
if (first === undefined) throw new Error('no ready step');
const assigned = must(
  reduce(
    ir,
    running,
    {
      kind: 'HUMAN_ACTIVATION',
      stepId: first.stepId,
      result: { status: 'ASSIGNED', assignmentIds: ['asg_1'] },
    },
    env(),
  ),
);
const step = assigned.steps.find((s) => s.stepId === first.stepId);
const complete: RuntimeInput = {
  kind: 'COMPLETE_STEP',
  stepId: first.stepId,
  expectedStepRevision: step?.revision ?? 0,
  outcome: null,
  by: BY,
  outputs: {},
  inputHash: `sha256:${'e'.repeat(64)}` as never,
  guards: {
    actor: { allowed: true, policyVersionId: 'pol' },
    inputs: null,
    activeHoldCount: 0,
    holdsPermitEvidenceCollection: true,
    evidence: [],
    scopeVersionId: null,
  },
};

function measure(name: string, fn: () => void): boolean {
  for (let i = 0; i < 50; i++) fn();
  const times: number[] = [];
  for (let i = 0; i < ITERATIONS; i++) {
    const t0 = performance.now();
    fn();
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const at = (q: number) => times[Math.min(times.length - 1, Math.floor(q * times.length))] ?? 0;
  const ok = at(0.95) <= P95_BUDGET_MS;
  process.stdout.write(
    `${ok ? 'ok  ' : 'SLOW'} ${name}: p50 ${at(0.5).toFixed(3)} ms, p95 ${at(0.95).toFixed(3)} ms, p99 ${at(0.99).toFixed(3)} ms\n`,
  );
  return ok;
}

const results = [
  measure('APPLY_DECISION starts the graph', () => must(reduce(ir, started, decide, env()))),
  measure('COMPLETE_STEP moves the token', () => must(reduce(ir, assigned, complete, env()))),
  measure('ADVANCE at quiescence', () => must(reduce(ir, assigned, { kind: 'ADVANCE' }, env()))),
];
if (results.includes(false)) process.exitCode = 1;
