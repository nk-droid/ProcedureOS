/** RULES pass instruction v1: obligations, evidence, approval policies (S07 design §5.2). */
export const RULES_PROMPT_V1 = {
  id: 'drafter.rules',
  version: '1',
  text: `Task: RULES.
The outline below lists the roles and steps already found. List what the SOP requires of them.

- obligations: one per requirement that must be met (a document, a review, an approval). key is camelCase. applicability is ALWAYS, CONDITIONAL (only in some cases; put the condition in the SOP's words in conditionText) or BY_RULE (activated by one of the existing rules listed below; give its ruleId). stepKey is the step that satisfies it. evidenceContract is a contract ref from the list below, or null. approvalRoleKey is the role that approves it, or null. waivable is YES or NO only when the SOP says so, else UNSTATED.
- evidence: what a step must collect. stepKey, contract (a ref below, or null), obligationKey (or null) and a short description.
- policies: approval independence the SOP requires: requesterSelfApproval (the requester may not approve their own request), evidencePerformerSoleApproval (who provided evidence may not be its sole approver), authorPublisherSeparation.
- separations: steps that must be done by different people (stepKeys, at least two).
- issues: as in the outline.

Outline:
{{OUTLINE}}
{{PATCH_CONTEXT}}
Evidence contracts:
{{CONTRACTS}}

Answer with JSON matching this schema:
{{SCHEMA}}`,
} as const;
