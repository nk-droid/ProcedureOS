import type {
  ControlledActionKind,
  NodeType,
  ObligationApplicability,
  ObligationLifecycle,
  ObligationReusePolicy,
  QualificationDisposition,
  Sha256,
} from '@procedureos/contracts';
import type { ExprType } from '@procedureos/pdl';
import type { RuntimeExpr } from './env.js';

/*
 * The runtime's view of a compiled procedure (S10 design §2.1 `ir-view`, §12 P10). The IR adapter
 * (T10-008) maps the S06 canonical IR (IF-21) onto these types and fails closed when a required
 * field is missing; the core never reads the S06 IR directly. Route names, outcomes and
 * obligation keys are IR data (D-24).
 */

/** How a `decision` node picks its outgoing edge (S10 design §5.4). */
export type DecisionMode = 'DECISION_RULES' | 'CONDITIONS';

export type RuntimeNode = {
  readonly id: string;
  readonly type: NodeType;
  /** The node is decision-bound: S11/S13 complete it through a controlled action. */
  readonly controlledAction: ControlledActionKind | null;
  /** Outcome tokens the node may produce (approval outcomes, `ROUTE:<route>`, `COMPLETED`). */
  readonly outcomes: readonly string[];
  /** Obligation keys this node's completion satisfies. */
  readonly satisfies: readonly string[];
  /** Obligation keys that must be satisfied before the node becomes `READY`. */
  readonly requiresObligations: readonly string[];
  /** `end` nodes: which terminal they reach. */
  readonly endOutcome: 'SUCCESS' | 'EXCEPTION' | 'FAILURE' | null;
  /** `decision` nodes only. */
  readonly decisionMode: DecisionMode | null;
  /** The role the node's work is assigned to; the responsible role of its block reasons. */
  readonly assignmentRole: string | null;
  /** `validation` nodes: the checks that decide `VALID` / `INVALID`. */
  readonly checks?: readonly RuntimeCheck[];
};

/** One validation check; a failing or unknown blocking check makes the node `INVALID`. */
export type RuntimeCheck = {
  readonly id: string;
  readonly when: RuntimeExpr;
  /** `severity: error` (the default); warnings never fail the node. */
  readonly blocking: boolean;
};

export type RuntimeEdge = {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  /** `NEXT`, `GUARD`, an outcome token, `ROUTE:<route>`, `ERROR` or `DEFAULT`. */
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
  /** Source clauses (`source-clause:…`) the obligation is grounded in. */
  readonly provenance: readonly string[];
};

/** One rule outcome (S06 `IROutcome`). */
export type RuntimeRuleOutcome = {
  readonly route: string;
  readonly routeClass: 'PROCEED' | 'REVIEW' | 'HOLD';
  readonly permittedDispositions: readonly QualificationDisposition[];
  /** Obligation keys the outcome activates. */
  readonly activate: readonly string[];
};

/** A typed input a rule reads: a fact field `root.field` or a run input `inputs.name`. */
export type RuntimeRuleInput = {
  readonly path: string;
  readonly required: boolean;
  readonly factRoot: string | null;
};

export type RuntimeRule = {
  readonly id: string;
  readonly when: RuntimeExpr;
  readonly inputs: readonly RuntimeRuleInput[];
  readonly onTrue: RuntimeRuleOutcome;
  /** `null`: an UNKNOWN result continues with the next rule (S06 design §4.3). */
  readonly onUnknown: RuntimeRuleOutcome | null;
  readonly provenance: readonly string[];
};

/** `decisionRules`: first match in declared order, else `otherwise` (CDR-006). */
export type RuntimeRuleSet = {
  /** Canonical hash of the rule set as compiled. */
  readonly rulesHash: Sha256;
  /** `decisionRules.provenance`, or the procedure key when none is declared. */
  readonly provenance: string;
  /** The decision nodes that route on the rules' outcome. */
  readonly evaluatedAt: readonly string[];
  readonly rules: readonly RuntimeRule[];
  readonly otherwise: RuntimeRuleOutcome;
};

/** A declared context fact field the decision inputs are built from (design §5.5.2). */
export type RuntimeFactField = {
  readonly root: string;
  readonly name: string;
  readonly type: ExprType;
  readonly required: boolean;
  readonly maxAgeSeconds: number | null;
};

export type RuntimeInputDecl = {
  readonly name: string;
  readonly type: ExprType;
  readonly required: boolean;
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
  readonly rules: RuntimeRuleSet | null;
  readonly inputs: readonly RuntimeInputDecl[];
  readonly facts: readonly RuntimeFactField[];
  /** Context freshness tolerance from the contract (`maxAgeSeconds`); `null` without a contract. */
  readonly contextMaxAgeSeconds: number | null;
  readonly completion: RuntimeCompletionPolicy;
  /** `null` when the procedure has no context contract (S10-DR-008). */
  readonly contextContractRef: string | null;
};
