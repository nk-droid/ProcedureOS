import type {
  AccessContext,
  CoverageState,
  FactState,
  Instant,
  ObligationLifecycle,
  ObligationStatus,
  ProvenanceClass,
  QueryMethod,
  VerificationStatus,
} from '@procedureos/contracts';
import type { MessageRef } from '../i18n/useUiKitText.js';

/*
 * UI-required field sets (design §4.3) for the trace, coverage, freshness and obligation
 * components. Restricted items are separate types that cannot carry a title, excerpt, count or
 * link (CDR-014), so a permission-filtered read model cannot leak them through these props.
 * T17-008 moves them to `packages/contracts/src/experience/ui-read-models.ts`.
 */

/** The role to contact about a restricted item (S17-DR-041). */
export type ContactRoleRef = { readonly roleKey: string; readonly displayName: string };

/** A source or record the viewer may open; the app decides how `href` navigates. */
export type TraceLinkView = { readonly href: string; readonly label: string };

/** A display-ready known value. */
export type FactValueView =
  | { readonly kind: 'TEXT'; readonly text: string }
  | { readonly kind: 'MESSAGE'; readonly message: MessageRef }
  | { readonly kind: 'NUMBER'; readonly value: number; readonly unit?: string }
  | { readonly kind: 'BOOLEAN'; readonly value: boolean }
  | { readonly kind: 'INSTANT'; readonly value: Instant };

/** How a fact was retrieved and verified, and with whose access (CTX-005–007). */
export type FactProvenanceView = {
  readonly queryMethod?: QueryMethod;
  readonly verificationStatus?: VerificationStatus;
  readonly provenanceClass?: ProvenanceClass;
  readonly accessContext?: AccessContext;
};

/** A context fact in one of the four `FactState`s, or restricted (INV-05, design §5.7.2). */
export type FactView =
  | { readonly restricted: true; readonly contactRole?: ContactRoleRef }
  | (FactProvenanceView & { readonly restricted: false } & (
        | { readonly state: Extract<FactState, 'known'>; readonly value: FactValueView }
        | { readonly state: Extract<FactState, 'unknown'>; readonly unknownReason: MessageRef }
        | { readonly state: Extract<FactState, 'stale'>; readonly checkedAt: Instant }
        | { readonly state: Extract<FactState, 'conflict'> }
      ));

/** One source's coverage (S05): "none recorded" is only true inside a complete declared scope. */
export type SourceCoverageView = {
  readonly sourceLabel: string;
  readonly state: CoverageState;
  readonly declaredScope: MessageRef;
  readonly accessContext: AccessContext;
};

/** Freshness is decided by the server against its tolerance; the UI never recomputes it. */
export type FreshnessState = 'FRESH' | 'STALE' | 'UNKNOWN';

export type FreshnessView = {
  readonly checkedAt: Instant;
  readonly state: FreshnessState;
  readonly toleranceSeconds?: number;
};

export type ExplanationNodeKind =
  'FACT' | 'CLAUSE' | 'RULE' | 'OBLIGATION' | 'EVIDENCE_ASSESSMENT' | 'DECISION';

/** A node the viewer may see; `children` are the nodes that support it. */
export type PermittedExplanationNodeView = FactProvenanceView & {
  readonly nodeId: string;
  readonly kind: ExplanationNodeKind;
  readonly restricted: false;
  readonly text: MessageRef;
  readonly sourceLink?: TraceLinkView;
  readonly at?: Instant;
  /** A `FACT` node's value with its typed state. */
  readonly fact?: FactView;
  readonly children?: readonly ExplanationNodeView[];
};

/** A placeholder: no title, excerpt, link, time or child count (CDR-014). */
export type RestrictedExplanationNodeView = {
  readonly nodeId: string;
  readonly kind: ExplanationNodeKind;
  readonly restricted: true;
  readonly contactRole?: ContactRoleRef;
};

export type ExplanationNodeView = PermittedExplanationNodeView | RestrictedExplanationNodeView;

/** S05 `getDecisionExplanation` (IF-18), filtered to what the viewer may see. */
export type PermissionFilteredExplanationView = {
  readonly decisionId: string;
  readonly evaluatedAt: Instant;
  readonly decisionRevision: number;
  readonly obligationRevision: number;
  readonly nodes: readonly ExplanationNodeView[];
  readonly coverage: readonly SourceCoverageView[];
  readonly freshness: FreshnessView;
};

/** A reference the viewer may or may not be permitted to see. */
export type PermittedRefView =
  | { readonly restricted: false; readonly label: string; readonly link?: TraceLinkView }
  | { readonly restricted: true; readonly contactRole?: ContactRoleRef };

/** An obligation with its lifecycle and, for context-activated ones, its source (S17-DR-034). */
export type ObligationView = {
  readonly obligationId: string;
  readonly label: MessageRef;
  readonly status: ObligationStatus;
  readonly lifecycle: ObligationLifecycle;
  readonly activatingFinding?: PermittedRefView;
  readonly activatingRule?: PermittedRefView;
  readonly requiredEvidence: readonly MessageRef[];
};
