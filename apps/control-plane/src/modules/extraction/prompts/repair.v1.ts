/** COMPILE_REPAIR instruction v1: answer compile diagnostics with item patches (S07 §5.9). */
export const REPAIR_PROMPT_V1 = {
  id: 'drafter.repair',
  version: '1',
  text: `Task: REPAIR.
The program built a draft from your items and the compiler reported the errors below. Each names a code, the place in the draft (a JSON pointer), a message and a hint. Change your items so the draft compiles; do not add items the SOP does not support.

Answer with patches. op is update (fields holds only the fields to change, with the same names and values as in the item schema) or remove. itemKind is role, step, end, obligation, evidence or separation. key is the item's key; an evidence item is named <stepKey>#<n>, n counting from 1 in listed order. Keys and citations cannot be changed.

Your items:
{{ITEMS}}

Errors:
{{DIAGNOSTICS}}

Answer with JSON matching this schema:
{{SCHEMA}}`,
} as const;
