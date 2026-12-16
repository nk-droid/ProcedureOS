import type { ActivatedObligation, Instant } from '@procedureos/contracts';
import type { IdSource } from '../types/env.js';
import type { DecisionApplication } from '../types/inputs.js';
import type { RuntimeIr, RuntimeObligationDef } from '../types/ir-view.js';
import type { ExecObligation } from '../types/state.js';
import { NO_SUPPORTING_FACTS, incompatibility } from './compatibility.js';
import { isTerminalObligationStatus } from './transitions.js';

/*
 * Obligation materialization (T10-007, design §5.5.3, CDR-012, INV-06). Activation is sticky: an
 * instance a later decision no longer activates keeps its status and is only marked
 * `NOT_ACTIVATED_BY_CURRENT_DECISION`; nothing is deleted. A key without a live instance (none,
 * or the latest `RETIRED` or `TRANSFERRED`) gets a new `ACTIVE` instance with `instance_seq + 1`.
 * A satisfaction the new decision does not support moves to `REQUIRES_REVIEW`.
 */

export type MaterializeResult = {
  readonly obligations: readonly ExecObligation[];
  /** Keys that got a new `ACTIVE` instance. */
  readonly created: readonly string[];
  /** Keys whose satisfaction moved to `REQUIRES_REVIEW`. */
  readonly needsReview: readonly string[];
  /** Whether anything changed: the obligation revision then increments. */
  readonly changed: boolean;
};

const ALWAYS: readonly RuntimeObligationDef['applicability'][] = [
  'ALWAYS',
  'ALWAYS_BEFORE_QUALIFICATION',
];

/** The obligation keys `decision` makes applicable, in key order. */
export function applicableKeys(ir: RuntimeIr, decision: DecisionApplication): string[] {
  const always = ir.obligations.filter((o) => ALWAYS.includes(o.applicability)).map((o) => o.key);
  const activated = decision.activatedObligations.map((a) => a.key);
  return [...new Set([...always, ...activated])].sort();
}

function latestByKey(current: readonly ExecObligation[]): Map<string, ExecObligation> {
  const latest = new Map<string, ExecObligation>();
  for (const o of current) {
    const seen = latest.get(o.key);
    if (seen === undefined || o.instanceSeq > seen.instanceSeq) latest.set(o.key, o);
  }
  return latest;
}

function newInstance(
  def: RuntimeObligationDef,
  activation: ActivatedObligation | undefined,
  seq: number,
  decision: DecisionApplication,
  obligationRevision: number,
  at: Instant,
  ids: IdSource,
): ExecObligation {
  return {
    obligationId: ids.next('obl'),
    key: def.key,
    instanceSeq: seq,
    lifecycle: def.lifecycle,
    applicability: def.applicability,
    status: 'ACTIVE',
    activationState: 'ACTIVATED_BY_CURRENT_DECISION',
    activatedByDecisionId: decision.decisionId,
    activatedAt: at,
    activatedObligationRevision: obligationRevision,
    activatingRuleId: activation?.ruleId ?? null,
    activatingFacts: activation?.supportingFacts ?? {
      inputNames: [],
      factIds: [],
      valuesHash: NO_SUPPORTING_FACTS,
      snapshotId: decision.snapshotId,
    },
    governingSource: activation?.governingSource ?? {
      ruleProvenance: def.provenance[0] ?? `obligation:${def.key}`,
    },
    evidenceContractRef: def.evidenceContractRef,
    approvalRoleKey: def.approvalRoleKey,
    nodeId: def.nodeId,
    waivable: def.waivable,
    reusePolicy: def.reusePolicy,
    currentDecisionId: decision.decisionId,
    satisfied: null,
    reviewRequired: null,
    waiverId: null,
    trackedOnQualification: false,
    statusChangedAt: at,
  };
}

/**
 * Applies `decision` to the run's obligations. `obligationRevision` is the revision the change
 * would commit as (current + 1); it is recorded on new instances.
 */
export function materializeObligations(
  ir: RuntimeIr,
  current: readonly ExecObligation[],
  decision: DecisionApplication,
  obligationRevision: number,
  at: Instant,
  ids: IdSource,
): MaterializeResult {
  const applicable = applicableKeys(ir, decision);
  const latest = latestByKey(current);
  const next = new Map(current.map((o) => [o.obligationId, o]));
  const created: string[] = [];
  const needsReview: string[] = [];
  let changed = false;
  const update = (before: ExecObligation, after: ExecObligation) => {
    if (JSON.stringify(before) !== JSON.stringify(after)) changed = true;
    next.set(after.obligationId, after);
  };

  for (const key of applicable) {
    const def = ir.obligations.find((o) => o.key === key);
    if (def === undefined) continue; // The adapter rejects dangling activations.
    const inst = latest.get(key);
    if (inst === undefined || inst.status === 'RETIRED' || inst.status === 'TRANSFERRED') {
      const activation = decision.activatedObligations.find((a) => a.key === key);
      const seq = (inst?.instanceSeq ?? 0) + 1;
      const fresh = newInstance(def, activation, seq, decision, obligationRevision, at, ids);
      next.set(fresh.obligationId, fresh);
      created.push(key);
      changed = true;
      continue;
    }
    let after: ExecObligation = {
      ...inst,
      activationState: 'ACTIVATED_BY_CURRENT_DECISION',
      currentDecisionId: decision.decisionId,
    };
    const reason = inst.status === 'SATISFIED' ? incompatibility(inst, decision) : null;
    if (reason !== null) {
      after = {
        ...after,
        status: 'REQUIRES_REVIEW',
        reviewRequired: {
          at,
          decisionId: decision.decisionId,
          reason,
          priorSatisfied: inst.satisfied,
        },
        statusChangedAt: at,
      };
      needsReview.push(key);
    }
    update(inst, after);
  }

  const applicableSet = new Set(applicable);
  for (const o of current) {
    if (applicableSet.has(o.key) || isTerminalObligationStatus(o.status)) continue;
    update(o, {
      ...o,
      activationState: 'NOT_ACTIVATED_BY_CURRENT_DECISION',
      currentDecisionId: decision.decisionId,
    });
  }

  const obligations = [...next.values()].sort((a, b) =>
    a.key < b.key ? -1 : a.key > b.key ? 1 : a.instanceSeq - b.instanceSeq,
  );
  return { obligations, created, needsReview, changed };
}
