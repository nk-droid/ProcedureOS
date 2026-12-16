import type {
  ControlledActionKind,
  NodeType,
  ObligationApplicability,
  ObligationLifecycle,
  ObligationReusePolicy,
  Sha256,
} from '@procedureos/contracts';
import type { RuntimeExpr } from './env.js';

/*
 * The runtime's view of a compiled procedure (S10 design §2.1 `ir-view`, §12 P10). The IR adapter
 * (T10-008) maps the S06 canonical IR (IF-21) onto these types and fails closed when a required
 * field is missing; the core never reads the S06 IR directly. Route names, outcomes and
 * obligation keys are IR data (D-24).
 */

export type RuntimeNode = {
  readonly id: string;
  readonly type: NodeType;
  /** The node is decision-bound: S11/S13 complete it through a controlled action. */
  readonly controlledAction: ControlledActionKind | null;
  /** Outcome tokens the node may produce (approval outcomes, routes, `SUCCESS`). */
  readonly outcomes: readonly string[];
  /** Obligation keys this node's completion satisfies. */
  readonly satisfies: readonly string[];
  /** Obligation keys that must be satisfied before the node becomes `READY`. */
  readonly requiresObligations: readonly string[];
  /** `end` nodes: which terminal they reach. */
  readonly endOutcome: 'SUCCESS' | 'EXCEPTION' | 'FAILURE' | null;
};

export type RuntimeEdge = {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  /** `NEXT`, an outcome token, `ROUTE:<route>`, `ERROR` or `DEFAULT`. */
  readonly on: string;
  readonly guard: RuntimeExpr | null;
  readonly priority: number;
  readonly isDefault: boolean;
};

export type RuntimeObligationDef = {
  readonly key: string;
  readonly lifecycle: ObligationLifecycle;
  readonly applicability: ObligationApplicability;
  /** Rule IDs whose outcome activates it (`ACTIVATED_BY_RULE`). */
  readonly activatedBy: readonly string[];
  readonly nodeId: string | null;
  readonly evidenceContractRef: string | null;
  readonly approvalRoleKey: string | null;
  readonly waivable: boolean;
  readonly reusePolicy: ObligationReusePolicy;
};

export type RuntimeCompletionPolicy = {
  readonly requireFinalDecisionAcknowledgment: boolean;
  readonly requireLinkedOngoingConditions: boolean;
};

export type RuntimeIr = {
  readonly procedureKey: string;
  readonly artifactHash: Sha256;
  readonly entry: string;
  readonly nodes: readonly RuntimeNode[];
  readonly edges: readonly RuntimeEdge[];
  readonly obligations: readonly RuntimeObligationDef[];
  readonly completion: RuntimeCompletionPolicy;
  /** `null` when the procedure has no context contract (S10-DR-008). */
  readonly contextContractRef: string | null;
};
