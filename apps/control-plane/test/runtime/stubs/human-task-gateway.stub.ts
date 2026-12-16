import { createHash } from 'node:crypto';
import type {
  ActorCheck,
  HumanActivationResult,
  HumanStepView,
  HumanTaskGateway,
  RuntimeTypedValue,
  StepClosure,
  StepInputResult,
  StepInputSubmission,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';

type Assignment = {
  readonly result: HumanActivationResult;
  readonly byAccount: ReadonlyMap<string, string>;
  closed: boolean;
};

const POLICY_VERSION_ID = 'stub-policy-1';

/**
 * In-memory `HumanTaskGateway` (IF-31) for S10 tests until S11 ships. One assignment per eligible
 * account; activation is idempotent per step; a closed step is not actionable. Passes
 * `HUMAN_TASK_GATEWAY_CASES`.
 */
export class InMemoryHumanTaskGateway implements HumanTaskGateway {
  private readonly eligible = new Map<string, readonly string[]>();
  private readonly required = new Map<string, readonly string[]>();
  private readonly assignments = new Map<string, Assignment>();
  private inputs = 0;
  /** Closures in call order, for S10 tests to assert on. */
  readonly closures: { readonly stepId: string; readonly closure: StepClosure }[] = [];

  setEligible(step: HumanStepView, accountIds: readonly string[]): Promise<void> {
    this.eligible.set(step.stepId, accountIds);
    return Promise.resolve();
  }

  requireFields(step: HumanStepView, fields: readonly string[]): Promise<void> {
    this.required.set(step.stepId, fields);
    return Promise.resolve();
  }

  onStepActivated(_tx: Tx, step: HumanStepView): Promise<HumanActivationResult> {
    const existing = this.assignments.get(step.stepId);
    if (existing !== undefined && !existing.closed) return Promise.resolve(existing.result);
    const accounts = this.eligible.get(step.stepId) ?? [];
    if (accounts.length === 0) {
      return Promise.resolve({ status: 'NO_ELIGIBLE_ASSIGNEE', assignmentIds: [] });
    }
    const byAccount = new Map(
      accounts.map((accountId, i) => [accountId, `${step.stepId}-asg-${String(i + 1)}`]),
    );
    const result: HumanActivationResult = {
      status:
        step.nodeType === 'approval'
          ? 'APPROVAL_OPEN'
          : accounts.length === 1
            ? 'ASSIGNED'
            : 'POOL_OPEN',
      assignmentIds: [...byAccount.values()],
    };
    this.assignments.set(step.stepId, { result, byAccount, closed: false });
    return Promise.resolve(result);
  }

  checkActor(
    _tx: Tx,
    ctx: TrustedContext,
    step: HumanStepView,
    action: 'START' | 'COMPLETE',
  ): Promise<ActorCheck> {
    const entry = this.assignments.get(step.stepId);
    if (entry === undefined || entry.closed) {
      return Promise.resolve({
        allowed: false,
        code: 'STEP_NOT_ACTIONABLE',
        policyVersionId: POLICY_VERSION_ID,
      });
    }
    const accountId = 'accountId' in ctx.principal ? ctx.principal.accountId : undefined;
    const assignmentId = accountId === undefined ? undefined : entry.byAccount.get(accountId);
    if (assignmentId === undefined) {
      return Promise.resolve({
        allowed: false,
        code: 'FORBIDDEN',
        policyVersionId: POLICY_VERSION_ID,
      });
    }
    return Promise.resolve({
      allowed: true,
      assignmentId,
      claimed: action === 'START',
      policyVersionId: POLICY_VERSION_ID,
    });
  }

  recordStepInputs(
    _tx: Tx,
    _ctx: TrustedContext,
    step: HumanStepView,
    sub: StepInputSubmission,
  ): Promise<StepInputResult> {
    const missing = (this.required.get(step.stepId) ?? []).filter((field) => {
      const value = sub.values[field];
      return value === undefined || value === null || value === '';
    });
    if (missing.length > 0) {
      return Promise.resolve({
        ok: false,
        fieldErrors: missing.map((path) => ({
          path,
          code: 'REQUIRED',
          message: `${path} is required`,
        })),
      });
    }
    const outputs: Record<string, RuntimeTypedValue> = {};
    for (const { field, variable } of step.node.outputs) {
      const value = sub.values[field];
      if (value !== undefined) outputs[variable] = typed(value);
    }
    this.inputs += 1;
    return Promise.resolve({
      ok: true,
      stepInputId: `${step.stepId}-input-${String(this.inputs)}`,
      payloadHash: `sha256:${createHash('sha256').update(JSON.stringify(sub.values)).digest('hex')}`,
      outputs,
    });
  }

  onStepClosed(_tx: Tx, step: HumanStepView, closure: StepClosure): Promise<void> {
    const entry = this.assignments.get(step.stepId);
    if (entry !== undefined) entry.closed = true;
    this.closures.push({ stepId: step.stepId, closure });
    return Promise.resolve();
  }
}

/** Form values as typed values: strings, booleans, safe integers and nested JSON. */
function typed(value: unknown): RuntimeTypedValue {
  if (value === null) return { t: 'null' };
  if (typeof value === 'boolean') return { t: 'boolean', v: value };
  if (typeof value === 'number' && Number.isSafeInteger(value)) return { t: 'integer', v: value };
  if (typeof value === 'number') return { t: 'decimal', v: String(value) };
  if (Array.isArray(value)) return { t: 'array', v: value.map(typed) };
  if (typeof value === 'object') {
    return {
      t: 'object',
      v: Object.fromEntries(Object.entries(value).map(([k, v]) => [k, typed(v)])),
    };
  }
  return { t: 'string', v: typeof value === 'string' ? value : JSON.stringify(value) };
}
