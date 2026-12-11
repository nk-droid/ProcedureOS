import type {
  ControlledActionKind,
  DataOrigin,
  DecisionAuthorityMode,
  ExecutionState,
  ExternalApplicationStatus,
  FindingApplicability,
  FindingContainment,
  FindingCorrectiveAction,
  FindingDisposition,
  FindingEffectiveness,
  HoldStatus,
  Instant,
  QualificationDisposition,
  QualificationSubjectKind,
} from '@procedureos/contracts';
import type { MessageRef } from '../i18n/useUiKitText.js';
import type { RegionState } from '../state/regionState.js';
import type { RestrictionStatus } from '../tokens/statusTones.js';

/*
 * UI-required field sets (design §4.3) for the qualification and authority components. They are
 * display-ready: text arrives as message references, enums come from contracts. T17-008 moves
 * them to `packages/contracts/src/experience/ui-read-models.ts`, which owners' result types
 * satisfy structurally.
 */

/** A scope dimension the resolver could not settle renders "Unresolved", never blank. */
export type Unresolved = 'UNRESOLVED';

export type ScopeRef = { readonly id: string; readonly label: string };

export type QualificationScopeView = {
  readonly scopeVersionId: string;
  readonly supplier: ScopeRef;
  readonly supplierSite: ScopeRef | Unresolved;
  readonly receivingPlant: ScopeRef | Unresolved;
  readonly subjectKind: QualificationSubjectKind;
  readonly subject: (ScopeRef & { readonly revision?: string }) | Unresolved;
};

/** Restriction owner: a role, or a person when the viewer may see names (S17-DR-041). */
export type OwnerRef = { readonly kind: 'ROLE' | 'PERSON'; readonly displayName: string };

export type RestrictionView = {
  readonly restrictionId: string;
  /** Restriction kind label (S13 `QualificationRestrictionKind`). */
  readonly kind: MessageRef;
  readonly description: MessageRef;
  readonly owner: OwnerRef;
  readonly validUntil?: Instant;
  readonly status: RestrictionStatus;
};

export type JiraStatusCategory = 'TODO' | 'IN_PROGRESS' | 'DONE';

export type JiraIssueStatusView = {
  readonly issueKey: string;
  readonly statusName: string;
  readonly statusCategory: JiraStatusCategory;
};

/** A quality finding's four separate states plus applicability (QLF-004/005). */
export type QualityFindingView = {
  readonly findingId: string;
  /** Source key such as `NCR-204`; owners omit it when the viewer may not see the source. */
  readonly displayKey?: string;
  readonly title?: string;
  readonly disposition: FindingDisposition;
  readonly containment: FindingContainment;
  readonly correctiveAction: FindingCorrectiveAction;
  readonly effectiveness: FindingEffectiveness;
  readonly applicability: FindingApplicability;
  readonly applicabilityReason?: MessageRef;
  /** Jira work item tracking the corrective action; its status never closes the finding. */
  readonly correctiveActionIssue?: JiraIssueStatusView;
};

export type ExternalApplicationView = {
  readonly status: ExternalApplicationStatus;
  readonly targetSystemLabel: string;
  readonly isReferenceAdapter: boolean;
  readonly lastConfirmedAt?: Instant;
  readonly lastAttemptAt?: Instant;
  /** Diagnostic code; shown only under "Technical details" (S17-DR-039). */
  readonly failureCode?: string;
  /** Safe, localized failure reason for the main text. */
  readonly failureReason?: MessageRef;
};

export type QualificationStatusView = {
  readonly recordId?: string;
  readonly scope: QualificationScopeView;
  readonly disposition: QualificationDisposition;
  readonly validFrom?: Instant;
  readonly validUntil?: Instant;
  readonly restrictions: readonly RestrictionView[];
  readonly openFindings: readonly QualityFindingView[];
  readonly authority: DecisionAuthorityMode;
  readonly external?: ExternalApplicationView;
  readonly supersededBy?: string;
  readonly dataOrigin: DataOrigin;
  readonly namespace?: string;
};

export type OperationalHoldView = {
  readonly holdId: string;
  readonly status: HoldStatus;
  readonly reason: MessageRef;
  readonly actionKinds: readonly ControlledActionKind[];
  readonly origin: { readonly changeReviewId?: string };
  readonly releaseConditions: readonly MessageRef[];
  readonly effectiveFrom: Instant;
};

/** Active holds for a scope with the state of the region that loaded them. */
export type HoldsRegion = {
  readonly items: readonly OperationalHoldView[];
  readonly state: RegionState;
};

/** The execution fields the historical-record region needs; `ExecutionSummaryView` satisfies it. */
export type ExecutionOutcomeView = {
  readonly runId: string;
  readonly procedure: { readonly name: string };
  readonly version: { readonly semver: string };
  readonly state: ExecutionState;
  readonly startedAt: Instant;
  readonly completedAt?: Instant;
  readonly dataOrigin: DataOrigin;
  readonly namespace?: string;
};
