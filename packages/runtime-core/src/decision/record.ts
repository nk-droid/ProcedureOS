import type {
  ActivatedObligation,
  DecisionEvaluationKind,
  DecisionEvaluationRecord,
  EvaluationPrincipal,
  Instant,
  PrefixedId,
  QualificationDisposition,
  Sha256,
  TypedDecisionInput,
} from '@procedureos/contracts';
import type { RuntimeEvaluator } from '../types/env.js';
import type { DecisionApplication } from '../types/inputs.js';
import type { RuntimeIr, RuntimeRuleOutcome } from '../types/ir-view.js';
import type { DecisionId, RunId, SnapshotId } from '../types/state.js';
import { RUNTIME_CORE_VERSION } from '../version.js';
import { evaluateRules } from './evaluate.js';
import { bindingsOf, buildInputs } from './inputs.js';
import type { DecisionSnapshot, RunInputValues } from './inputs.js';
import {
  evaluationHash,
  materialInputNames,
  materialInputsHash,
  supportingValuesHash,
} from './material-hash.js';

/*
 * One decision evaluation and its immutable record (T10-006, CDR-009, S10-DR-020–029). The core
 * computes everything from the IR, the snapshot, the run inputs and the trusted evaluation time;
 * the shell adds identity, revisions and the principal and inserts the row.
 */

export type DecisionEvaluation = {
  readonly inputs: readonly TypedDecisionInput[];
  readonly materialInputsHash: Sha256;
  readonly rulesHash: Sha256;
  readonly route: string;
  readonly routeClass: RuntimeRuleOutcome['routeClass'];
  readonly permittedDispositions: readonly QualificationDisposition[];
  readonly matchedRuleIds: readonly string[];
  readonly ruleResults: readonly DecisionEvaluationRecord['ruleResults'][number][];
  readonly reasonCodes: readonly string[];
  readonly activatedObligations: readonly ActivatedObligation[];
  readonly snapshotId: SnapshotId | null;
  readonly evaluationTime: Instant;
  readonly evaluationHash: Sha256;
};

export type EvaluateDecisionInput = {
  readonly snapshot: DecisionSnapshot | null;
  readonly runInputs: RunInputValues;
  /** Trusted time of this evaluation (S10-DR-025); a replay reuses the recorded one. */
  readonly evaluationTime: Instant;
};

const CLAUSE = 'source-clause:';
const clip = (text: string, max: number) => (text.length > max ? text.slice(0, max) : text);

/**
 * Evaluates the IR's decision rules; `null` for a procedure without rules (S10-DR-008). Pure and
 * deterministic: the same IR, inputs and time give the same evaluation and hashes.
 */
export function evaluateDecision(
  ir: RuntimeIr,
  input: EvaluateDecisionInput,
  evaluator: RuntimeEvaluator,
): DecisionEvaluation | null {
  const rules = ir.rules;
  if (rules === null) return null;
  const inputs = buildInputs(ir, input.snapshot, input.runInputs);
  const evaluation = evaluateRules(
    rules,
    inputs,
    bindingsOf(ir, inputs),
    evaluator,
    input.evaluationTime,
  );
  const rule = evaluation.selectedRule;
  const inputNames = [...new Set(rule?.inputs.map((i) => i.path) ?? [])].sort();
  const supporting = inputs.filter((i) => inputNames.includes(i.name));
  const snapshotId = input.snapshot?.id ?? null;
  const activatedObligations = [...new Set(evaluation.outcome.activate)].sort().map((key) => {
    const def = ir.obligations.find((o) => o.key === key);
    const provenance = [...(rule?.provenance ?? []), ...(def?.provenance ?? [])];
    const clause = provenance.find((p) => p.startsWith(CLAUSE));
    return {
      key,
      ruleId: rule?.id ?? null,
      supportingFacts: {
        inputNames,
        factIds: [...new Set(supporting.flatMap((i) => i.factIds))].slice(0, 256),
        valuesHash: supportingValuesHash(inputs, inputNames),
        snapshotId,
      },
      governingSource: {
        ruleProvenance: clip(provenance[0] ?? rules.provenance, 512),
        ...(clause === undefined ? {} : { clauseRef: clip(clause, 256) }),
      },
      lifecycle: def?.lifecycle ?? 'EXECUTION_GATE',
    } satisfies ActivatedObligation;
  });
  // Only what a rule reads is material (S10-DR-025): every input is still recorded.
  const names = materialInputNames(rules);
  const material = materialInputsHash(inputs.filter((i) => names.has(i.name)));
  return {
    inputs,
    materialInputsHash: material,
    rulesHash: rules.rulesHash,
    route: evaluation.outcome.route,
    routeClass: evaluation.outcome.routeClass,
    permittedDispositions: evaluation.outcome.permittedDispositions,
    matchedRuleIds: evaluation.matchedRuleIds,
    ruleResults: evaluation.ruleResults,
    reasonCodes: evaluation.reasonCodes,
    activatedObligations,
    snapshotId,
    evaluationTime: input.evaluationTime,
    evaluationHash: evaluationHash({
      artifactHash: ir.artifactHash,
      rulesHash: rules.rulesHash,
      materialInputsHash: material,
      evaluationTime: input.evaluationTime,
      route: evaluation.outcome.route,
      matchedRuleIds: evaluation.matchedRuleIds,
      ruleResults: evaluation.ruleResults,
      permittedDispositions: evaluation.outcome.permittedDispositions,
      activatedObligationKeys: activatedObligations.map((o) => o.key),
      runtimeCoreVersion: RUNTIME_CORE_VERSION,
    }),
  };
}

/** What the shell knows about the row that the evaluation does not. */
export type DecisionRecordMeta = {
  readonly decisionId: DecisionId;
  readonly runId: RunId;
  readonly evaluationKind: DecisionEvaluationKind;
  readonly checkpointId: PrefixedId<'chk'> | null;
  readonly checkpointAttemptKey: string;
  readonly nodeId: string | null;
  readonly executionRevision: number;
  readonly decisionRevision: number;
  readonly obligationRevision: number;
  readonly supersedesDecisionId: DecisionId | null;
  readonly procedureVersionId: PrefixedId<'pv'>;
  readonly artifactHash: Sha256;
  readonly contextContractRef: string | null;
  readonly snapshotHash: Sha256 | null;
  readonly principal: EvaluationPrincipal;
  readonly dataOrigin: DecisionEvaluationRecord['dataOrigin'];
  readonly createdAt: Instant;
};

/** The immutable `decision_evaluations` row (CDR-009). */
export function decisionRecord(
  evaluation: DecisionEvaluation,
  ruleSetProvenance: string,
  meta: DecisionRecordMeta,
): DecisionEvaluationRecord {
  return {
    decisionId: meta.decisionId,
    runId: meta.runId,
    evaluationKind: meta.evaluationKind,
    checkpointId: meta.checkpointId,
    checkpointAttemptKey: meta.checkpointAttemptKey,
    nodeId: meta.nodeId,
    executionRevision: meta.executionRevision,
    decisionRevision: meta.decisionRevision,
    obligationRevision: meta.obligationRevision,
    supersedesDecisionId: meta.supersedesDecisionId,
    procedureVersionId: meta.procedureVersionId,
    artifactHash: meta.artifactHash,
    rulesHash: evaluation.rulesHash,
    ruleSetProvenance: { provenance: clip(ruleSetProvenance, 512), ruleVersions: {} },
    contextContractRef: meta.contextContractRef,
    snapshotId: evaluation.snapshotId,
    snapshotHash: meta.snapshotHash,
    inputs: [...evaluation.inputs],
    materialInputsHash: evaluation.materialInputsHash,
    evaluationTime: evaluation.evaluationTime,
    principal: meta.principal,
    ruleResults: [...evaluation.ruleResults],
    matchedRuleIds: [...evaluation.matchedRuleIds],
    route: evaluation.route,
    reasonCodes: [...evaluation.reasonCodes],
    permittedDispositions: [...evaluation.permittedDispositions],
    activatedObligations: [...evaluation.activatedObligations],
    runtimeCoreVersion: RUNTIME_CORE_VERSION,
    evaluationHash: evaluation.evaluationHash,
    dataOrigin: meta.dataOrigin,
    createdAt: meta.createdAt,
  };
}

/** The reducer input for a recorded decision (`APPLY_DECISION`). */
export function decisionApplication(
  evaluation: DecisionEvaluation,
  decisionId: DecisionId,
  scopeVersionId: string | null,
): DecisionApplication {
  return {
    decisionId,
    route: evaluation.route,
    matchedRuleIds: evaluation.matchedRuleIds,
    permittedDispositions: evaluation.permittedDispositions,
    activatedObligations: evaluation.activatedObligations,
    scopeVersionId,
    snapshotId: evaluation.snapshotId,
  };
}
