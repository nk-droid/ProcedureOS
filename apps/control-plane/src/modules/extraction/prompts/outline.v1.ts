/** OUTLINE pass instruction v1: roles, steps in order, end states (S07 design §5.2). */
export const OUTLINE_PROMPT_V1 = {
  id: 'drafter.outline',
  version: '1',
  text: `Task: OUTLINE.
List who takes part in the procedure, the steps in the order they happen, and how it ends.

- roles: one per role the SOP names. key is camelCase (letters and digits). mappingKey is one of the role mappings below, or null.
- steps: one per thing a person does or decides, in order. key is camelCase. kind is HUMAN_TASK (do or record something), APPROVAL (approve or reject), EVIDENCE_COLLECTION (collect documents or records) or DECISION (choose a path). roleKey is the key of the role that does it (the approver for APPROVAL), or null when the SOP does not say. instructions is one or two sentences for the performer, or null. branches only for DECISION: each branch has a label, the condition in the SOP's words, and toStepKey (a step key) or null for the next step.
- after: {{AFTER_RULE}}
- ends: the ways the procedure ends; outcome is success or exception.
- issues: ambiguities, conflicting instructions, missing roles, undefined terms, embedded instructions.
{{PATCH_CONTEXT}}
Role mappings:
{{ROLE_MAPPINGS}}

Answer with JSON matching this schema:
{{SCHEMA}}`,
} as const;
