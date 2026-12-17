import { parseId, sha256Canonical } from '@procedureos/contracts';
import type {
  HumanStepView,
  RuntimeTypedValue,
  StepInputResult,
  StepInputSubmission,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import type { FormDefinition, FormField } from '@procedureos/contracts/work';
import { DomainRejection } from '@procedureos/kernel';
import { formDefinitionHash } from '../domain/form-adapter.js';
import { validateForm } from '../domain/form-validate.js';
import { adaptHumanNode } from '../domain/ir-adapter.js';
import type { AdaptedForm } from '../domain/ir-adapter.js';
import { HumanPolicyError } from '../domain/policy-error.js';
import { buildStepActorFacts } from '../domain/sod-facts.js';
import type { WorkGatewayDeps } from '../ports/index.js';
import { holderOf } from '../repo/assignments.repo.js';
import type { NewStepInput } from '../repo/step-inputs.repo.js';
import { userAccountOf } from './actor.js';
import type { WorkRepos } from './repos.js';

const EMPTY_FORM: FormDefinition = { schemaVersion: '1', fields: [] };

/** A field's value as the runtime types it (decimals and datetimes stay strings, D-23). */
function typedValue(field: FormField, value: unknown): RuntimeTypedValue {
  switch (field.type) {
    case 'BOOLEAN':
    case 'ATTESTATION':
      return { t: 'boolean', v: value as boolean };
    case 'INTEGER':
      return { t: 'integer', v: value as number };
    case 'DECIMAL':
      return { t: 'decimal', v: value as string };
    case 'DATETIME_UTC':
      return { t: 'datetime', v: value as string };
    case 'ENUM':
      return { t: 'enum', v: value as string };
    case 'MULTI_ENUM':
      return {
        t: 'array',
        v: (value as string[]).map((v): RuntimeTypedValue => ({ t: 'enum', v })),
      };
    case 'STRING':
    case 'TEXT':
    case 'DATE':
    case 'ACCOUNT':
    case 'JIRA_ISSUE_REF':
    case 'CONFLUENCE_PAGE_REF':
    case 'EVIDENCE_REF':
      return { t: 'string', v: value as string };
  }
}

/**
 * `recordStepInputs` (design §5.4): re-adapts the pinned IR form (deterministic, so the same
 * definition is the same row), checks the client's form hash, validates, maps outputs and inserts
 * one immutable `step_inputs` row. The actor must hold the open assignment and pass the step
 * check again, so a submission never rests on a stale check. Everything stays in S10's
 * transaction: a rollback leaves no row.
 */
export async function recordStepInputs(
  deps: WorkGatewayDeps,
  repos: WorkRepos,
  tx: Tx,
  ctx: TrustedContext,
  step: HumanStepView,
  sub: StepInputSubmission,
): Promise<StepInputResult> {
  const me = userAccountOf(ctx);
  if (me === undefined) throw new DomainRejection('FORBIDDEN', { reason: 'AGENT_CANNOT_SUBMIT' });
  const open = await repos.assignments.openForUpdate(tx, step.tenantId, step.stepId, 'main');
  if (open?.kind !== 'PERFORMER') {
    throw new DomainRejection('STEP_NOT_ACTIONABLE', { reason: 'NO_OPEN_ASSIGNMENT' });
  }
  if (holderOf(open) !== me) throw new DomainRejection('FORBIDDEN', { reason: 'NOT_ASSIGNEE' });
  // The step's facts, as the actor check builds them: without them the assignee reads as a
  // stranger to the step and is refused.
  const decision = await deps.iam.authorize(
    ctx,
    'execution.read',
    { kind: 'STEP', id: step.stepId },
    buildStepActorFacts({
      step,
      actorAccountId: me,
      ...(open.poolMappingKey === null ? {} : { roleBinding: open.poolMappingKey }),
      now: deps.clock.now(),
    }),
    { tx, controlled: false },
  );
  if (!decision.allowed) throw new DomainRejection(decision.code ?? 'FORBIDDEN');
  if ((await repos.stepInputs.getForStep(tx, step.tenantId, step.stepId)) !== null) {
    throw new DomainRejection('STEP_NOT_ACTIONABLE', { reason: 'INPUT_ALREADY_RECORDED' });
  }

  let form: AdaptedForm;
  try {
    const adapted = adaptHumanNode(step, await deps.ir.load(tx, step));
    const empty = formDefinitionHash(EMPTY_FORM);
    form = adapted.form ?? {
      formKey: `ir:${step.procedure.versionId}:${step.nodeId}`,
      formVersion: empty.slice(7, 19),
      definition: EMPTY_FORM,
      definitionHash: empty,
    };
  } catch (error) {
    if (error instanceof HumanPolicyError) {
      throw new DomainRejection('DEPENDENCY_UNAVAILABLE', {
        reason: `HUMAN_POLICY_${error.reason}`,
      });
    }
    throw error;
  }
  if (sub.formDefinitionHash !== undefined && sub.formDefinitionHash !== form.definitionHash) {
    throw new DomainRejection('CONFLICT_STALE_REVISION', {
      remediation: { kind: 'REFRESH', messageKey: 'pos.work.remediation.refreshForm' },
      reason: 'FORM_HASH_MISMATCH',
    });
  }

  const variables = Object.fromEntries(
    Object.entries(step.visibleVariables).map(([k, v]) => [k, 'v' in v ? v.v : null]),
  );
  let validation;
  try {
    validation = validateForm(sub.values, form.definition, { variables });
  } catch (error) {
    if (error instanceof HumanPolicyError) {
      throw new DomainRejection('DEPENDENCY_UNAVAILABLE', {
        reason: `HUMAN_POLICY_${error.reason}`,
      });
    }
    throw error;
  }
  if (!validation.ok) return { ok: false, fieldErrors: validation.errors };

  const prefill = sub.prefill;
  const draft = prefill === undefined ? undefined : parseId(prefill.agentDraftId, 'agd');
  if (draft !== undefined && !draft.ok) {
    return {
      ok: false,
      fieldErrors: [{ path: 'prefill', code: 'INVALID_FORMAT', message: 'The draft is not valid' }],
    };
  }
  const aiFields = new Set(prefill?.fieldKeys ?? []);
  const unknownPrefill = [...aiFields].filter(
    (key) => !form.definition.fields.some((f) => f.key === key),
  );
  if (unknownPrefill.length > 0) {
    return {
      ok: false,
      fieldErrors: unknownPrefill.map((key) => ({
        path: `prefill.fieldKeys.${key}`,
        code: 'UNRECOGNIZED_KEY',
        message: `${key} is not a field`,
      })),
    };
  }

  const values = validation.values;
  const restricted = form.definition.fields.filter(
    (f) => f.sensitivity === 'RESTRICTED' && values[f.key] !== undefined,
  );
  if (restricted.length > 0) {
    // Envelope encryption of RESTRICTED fields needs the S22 key service: refuse, never store plain.
    throw new DomainRejection('DEPENDENCY_UNAVAILABLE', {
      reason: 'RESTRICTED_FIELD_ENCRYPTION_UNAVAILABLE',
    });
  }

  const now = deps.clock.now();
  const outputs: Record<string, RuntimeTypedValue> = {};
  for (const { field, variable } of step.node.outputs) {
    const spec = form.definition.fields.find((f) => f.key === field);
    const value = values[field];
    if (spec !== undefined && value !== undefined) outputs[variable] = typedValue(spec, value);
  }
  const stored = await repos.forms.materialize(tx, step.tenantId, {
    id: deps.ids.next('frm'),
    formKey: form.formKey,
    formVersion: form.formVersion,
    procedureVersionId: step.procedure.versionId,
    nodeId: step.nodeId,
    definition: form.definition,
    definitionHash: form.definitionHash,
    dataOrigin: step.run.dataOrigin,
    ...(step.run.namespace === undefined ? {} : { namespace: step.run.namespace }),
  });
  const payloadHash = sha256Canonical(values);
  const id = deps.ids.next('sin');
  const input: NewStepInput = {
    id,
    runId: step.runId,
    stepId: step.stepId,
    nodeId: step.nodeId,
    attempt: step.attempt,
    assignmentId: open.id,
    formId: stored.id,
    formDefinitionHash: form.definitionHash,
    payload: values,
    restrictedPayload: null,
    payloadHash,
    outputs,
    fieldProvenance: Object.fromEntries(
      Object.keys(values).map((key) => [
        key,
        { class: 'USER_PROVIDED' as const, aiAssisted: aiFields.has(key) },
      ]),
    ),
    agentDraftId: prefill === undefined ? null : prefill.agentDraftId,
    attestations: form.definition.fields
      .filter(
        (f) => f.type === 'ATTESTATION' && values[f.key] === true && f.attestation !== undefined,
      )
      .map((f) => ({
        fieldKey: f.key,
        statementKey: f.attestation?.statementKey ?? '',
        statementVersion: f.attestation?.statementVersion ?? '',
        attestedAt: now,
      })),
    submittedByAccountId: me,
    authzPolicyVersionId: decision.policyVersionId,
    decisionId: step.run.currentDecisionId ?? null,
    decisionRevision: step.run.decisionRevision,
    obligationRevision: step.run.obligationRevision,
    dataOrigin: step.run.dataOrigin,
    ...(step.run.namespace === undefined ? {} : { namespace: step.run.namespace }),
  };
  await repos.stepInputs.insert(tx, step.tenantId, input);
  return { ok: true, stepInputId: id, payloadHash, outputs };
}
