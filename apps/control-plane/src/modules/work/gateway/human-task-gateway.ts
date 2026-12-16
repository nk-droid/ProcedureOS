import type {
  ActorCheck,
  HumanActivationResult,
  HumanStepView,
  HumanTaskGateway,
  StepClosure,
  StepInputResult,
  StepInputSubmission,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import type { WorkGatewayDeps } from '../ports/index.js';
import { checkActor } from './actor.js';
import { activateStep, closeStep } from './activation.js';
import { recordStepInputs } from './inputs.js';
import { createWorkRepos } from './repos.js';
import type { WorkRepos } from './repos.js';

/**
 * S11's side of the runtime's `HumanTaskGateway` (IF-31): synchronous hooks inside S10's
 * transaction, DB-only (no network I/O). The port shape is S10's; this class only implements it.
 */
export class WorkHumanTaskGateway implements HumanTaskGateway {
  readonly #deps: WorkGatewayDeps;
  readonly #repos: WorkRepos;

  constructor(deps: WorkGatewayDeps, repos: WorkRepos = createWorkRepos(deps.clock)) {
    this.#deps = deps;
    this.#repos = repos;
  }

  onStepActivated(tx: Tx, step: HumanStepView): Promise<HumanActivationResult> {
    return activateStep(this.#deps, this.#repos, tx, step);
  }

  checkActor(
    tx: Tx,
    ctx: TrustedContext,
    step: HumanStepView,
    action: 'START' | 'COMPLETE',
  ): Promise<ActorCheck> {
    return checkActor(this.#deps, this.#repos, tx, ctx, step, action);
  }

  recordStepInputs(
    tx: Tx,
    ctx: TrustedContext,
    step: HumanStepView,
    sub: StepInputSubmission,
  ): Promise<StepInputResult> {
    return recordStepInputs(this.#deps, this.#repos, tx, ctx, step, sub);
  }

  onStepClosed(tx: Tx, step: HumanStepView, closure: StepClosure): Promise<void> {
    return closeStep(this.#repos, tx, step, closure);
  }
}
