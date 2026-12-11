import type { Instant } from '../time.js';

/**
 * Facts the evaluator needs about a resource (S03 design §4.1). Owning modules load them through
 * `AuthzFactsLoader`s; the evaluator itself does no I/O.
 */

/** From a procedure's PDL `policies.approvalAuthority` (S06/S09). */
export type ProcedureAuthzPolicies = {
  readonly requesterSelfApproval?: 'forbidden' | 'allowed';
  readonly evidencePerformerSoleApproval?: 'forbidden' | 'allowed';
  readonly requireIndependentReview?: boolean;
  /** Node-ID sets whose approvers must be distinct. */
  readonly distinctApproverSets?: readonly (readonly string[])[];
  readonly secondReviewFor?: readonly ('MIGRATION' | 'CHANGE_DISPOSITION')[];
};

export type ExecutionFacts = {
  readonly runId: string;
  readonly procedureId: string;
  readonly versionId: string;
  readonly requesterAccountId: string;
  readonly initiatorAccountId: string;
  readonly ownerAccountIds: readonly string[];
  readonly participantAccountIds: readonly string[];
  readonly procedureOwnerAccountIds: readonly string[];
  readonly orgUnitIds?: readonly string[];
  readonly policies: ProcedureAuthzPolicies;
};

export type ReviewOutcome = 'APPROVE' | 'REJECT' | 'REQUEST_CHANGES';

export type FactsMeta = {
  readonly loadedAt: Instant;
  /** Module that loaded the facts. */
  readonly loadedBy: string;
};

export type AuthzFacts = FactsMeta &
  (
    | { readonly kind: 'TENANT' }
    | {
        readonly kind: 'PROCEDURE';
        readonly procedureId: string;
        readonly ownerAccountIds: readonly string[];
      }
    | {
        readonly kind: 'PROCEDURE_DRAFT';
        readonly procedureId: string;
        readonly draftId: string;
        readonly ownerAccountIds: readonly string[];
        readonly authorAccountIds: readonly string[];
      }
    | {
        readonly kind: 'PROCEDURE_VERSION';
        readonly procedureId: string;
        readonly versionId: string;
        readonly ownerAccountIds: readonly string[];
        readonly draftAuthorAccountIds: readonly string[];
        readonly reviews: readonly {
          readonly reviewerAccountId: string;
          readonly outcome: ReviewOutcome;
        }[];
        readonly policies: ProcedureAuthzPolicies;
      }
    | {
        readonly kind: 'SOURCE';
        readonly sourceId: string;
        readonly procedureIds: readonly string[];
      }
    | { readonly kind: 'EXECUTION'; readonly execution: ExecutionFacts }
    | {
        readonly kind: 'STEP';
        readonly stepId: string;
        readonly nodeId: string;
        readonly assigneeAccountIds: readonly string[];
        readonly taskRoleBinding?: string;
        readonly performerAccountIds: readonly string[];
        readonly execution: ExecutionFacts;
      }
    | {
        readonly kind: 'APPROVAL';
        readonly stepId: string;
        readonly nodeId: string;
        readonly approvalRoleBinding: string;
        readonly requiredApprovals: number;
        readonly existingApprovals: readonly {
          readonly accountId: string;
          readonly outcome: ReviewOutcome;
        }[];
        readonly coveredPerformerAccountIds: readonly string[];
        readonly approversOfRelatedNodes: Readonly<Record<string, readonly string[]>>;
        readonly execution: ExecutionFacts;
      }
    | {
        readonly kind: 'EVIDENCE';
        readonly evidenceId: string;
        readonly submittedByAccountId: string;
        readonly reviewerRoleBinding?: string;
        readonly acceptance: 'PENDING' | 'ACCEPTED' | 'REJECTED' | 'INVALIDATED';
        readonly execution?: ExecutionFacts;
      }
    | {
        readonly kind: 'DEVIATION';
        readonly deviationId: string;
        readonly raisedByAccountId: string;
        readonly execution?: ExecutionFacts;
      }
    | {
        readonly kind: 'WAIVER';
        readonly waiverId: string;
        readonly requestedByAccountId: string;
        readonly deviationRaisedByAccountId: string;
        readonly deciderRoleBinding?: string;
        readonly execution?: ExecutionFacts;
      }
    | {
        readonly kind: 'QUALIFICATION_SCOPE' | 'QUALIFICATION_RECORD';
        readonly id: string;
        readonly decisionRoleBinding?: string;
        readonly execution?: ExecutionFacts;
        readonly procedureId?: string;
      }
    | {
        readonly kind: 'CHANGE_REVIEW' | 'CHANGE_IMPACT';
        readonly id: string;
        readonly procedureIds: readonly string[];
        readonly ownerAccountIds: readonly string[];
        readonly classifiedByAccountId?: string;
        readonly secondReviewRequired: boolean;
      }
    | {
        readonly kind: 'HOLD';
        readonly holdId: string;
        readonly placedByAccountId: string;
        readonly releaseRoleBinding?: string;
        readonly procedureIds: readonly string[];
      }
    | {
        readonly kind: 'MIGRATION_PLAN';
        readonly planId: string;
        readonly plannedByAccountId: string;
        readonly secondReviewRequired: boolean;
        readonly execution: ExecutionFacts;
      }
    | {
        /** A role, as a role assignment changes it (T03-013). */
        readonly kind: 'ROLE';
        readonly roleId: string;
        readonly roleKey: string;
        /** The role grants a CONTROLLED permission (S03-DR-034). */
        readonly grantsControlled: boolean;
        /** Set for an assignment (`assignRole`): who would receive the role. */
        readonly grantee?: {
          readonly type: 'USER' | 'GROUP';
          readonly id: string;
          /**
           * For a group: the evaluated accounts whose cached memberships place them in it, so a
           * self-grant through a group counts too (S03-DR-059). Empty for a user.
           */
          readonly memberAccountIds: readonly string[];
        };
      }
    | {
        /** A role mapping, as its commands change it (T03-017). */
        readonly kind: 'ROLE_MAPPING';
        readonly mappingId: string;
        readonly mappingKey: string;
        /** Membership can qualify for a CONTROLLED decision (S03-DR-034, S03-DR-059). */
        readonly grantsControlled: boolean;
        /** Set for a member being added (`addRoleMappingMember`): who would join the mapping. */
        readonly grantee?: {
          readonly type: 'USER' | 'GROUP';
          readonly id: string;
          /** For a group: the evaluated accounts whose cached memberships place them in it. */
          readonly memberAccountIds: readonly string[];
        };
      }
    | {
        readonly kind: 'GENERIC';
        readonly ownerAccountIds?: readonly string[];
        readonly participantAccountIds?: readonly string[];
        readonly createdByAccountId?: string;
        readonly procedureIds?: readonly string[];
      }
  );
