import type { DraftingDiagnosticView } from '@procedureos/contracts';
import { blockDelimiters } from '../domain/clauses.js';
import { evidenceKeys } from '../domain/repair.js';
import type { RawItems } from '../domain/repair.js';
import type { DraftingVocabulary } from '../domain/vocabulary.js';
import type { OutlineOutput } from '../schemas/passes.js';
import { PASS_SCHEMAS, jsonSchemaOf } from '../schemas/passes.js';
import { PROMPTS, fill } from './registry.js';

/*
 * Prompt rendering (pure). Only the source block carries SOP text; it goes in the request's stable
 * context, between the run's delimiters. Everything filled into the instruction is the package
 * vocabulary, the base version's own identifiers and names, the model's earlier items, or compiler
 * diagnostics.
 */

/** What a patch run tells the model about the published version it extends. */
export type BaseOutline = {
  readonly roles: readonly { readonly id: string; readonly label: string }[];
  readonly steps: readonly { readonly id: string; readonly type: string; readonly name: string }[];
  readonly rules: readonly string[];
  readonly obligations: readonly string[];
};

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const text = (value: unknown, fallback: string): string =>
  typeof value === 'string' ? value.slice(0, 120) : fallback;

export function baseOutlineOf(document: Record<string, unknown>): BaseOutline {
  const steps = Array.isArray(document['steps']) ? (document['steps'] as unknown[]) : [];
  const rules = record(document['decisionRules'])['rules'];
  return {
    roles: Object.entries(record(document['roles'])).map(([id, decl]) => ({
      id,
      label: text(record(decl)['label'], id),
    })),
    steps: steps.map((s) => {
      const step = record(s);
      const id = text(step['id'], '?');
      return { id, type: text(step['type'], '?'), name: text(step['name'], id) };
    }),
    rules: (Array.isArray(rules) ? rules : []).map((r) => text(record(r)['id'], '?')),
    obligations: Object.keys(record(document['obligations'])),
  };
}

const schemaText = (pass: keyof typeof PASS_SCHEMAS): string =>
  JSON.stringify(jsonSchemaOf(PASS_SCHEMAS[pass].zod));

export function systemText(boundary: string): string {
  const { open, close } = blockDelimiters(boundary);
  return fill(PROMPTS.system.text, { OPEN: open, CLOSE: close });
}

function roleMappingLines(vocabulary: DraftingVocabulary): string {
  return vocabulary.roleMappings.map((m) => `- ${m.key}: ${m.label}. ${m.description}`).join('\n');
}

function contractLines(vocabulary: DraftingVocabulary): string {
  return vocabulary.evidenceContracts
    .map((c) => `- ${c.ref}: ${c.title}. ${c.description}`.slice(0, 400))
    .join('\n');
}

function outlinePatchContext(base: BaseOutline): string {
  return [
    '',
    'This run changes a published procedure. Only the clauses that changed are shown; list only the roles and steps they add. Reuse an existing role key below as roleKey instead of repeating the role.',
    'Existing roles:',
    ...base.roles.map((r) => `- ${r.id}: ${r.label}`),
    'Existing steps, in order:',
    ...base.steps.map((s) => `- ${s.id} (${s.type}): ${s.name}`),
    '',
  ].join('\n');
}

export function outlineInstruction(
  vocabulary: DraftingVocabulary,
  base: BaseOutline | null,
): string {
  return fill(PROMPTS.outline.text, {
    AFTER_RULE:
      base === null
        ? 'always null: the steps follow one another in the order listed.'
        : 'the key of the existing or new step this step follows.',
    PATCH_CONTEXT: base === null ? '' : outlinePatchContext(base),
    ROLE_MAPPINGS: roleMappingLines(vocabulary),
    SCHEMA: schemaText('OUTLINE'),
  });
}

export function rulesInstruction(
  vocabulary: DraftingVocabulary,
  outline: OutlineOutput,
  base: BaseOutline | null,
): string {
  const summary = {
    roles: [
      ...(base?.roles.map((r) => ({ key: r.id, label: r.label })) ?? []),
      ...outline.roles.map((r) => ({ key: r.key, label: r.label })),
    ],
    steps: [
      ...(base?.steps.map((s) => ({ key: s.id, name: s.name, kind: s.type })) ?? []),
      ...outline.steps.map((s) => ({ key: s.key, name: s.name, kind: s.kind, roleKey: s.roleKey })),
    ],
  };
  const patch =
    base === null
      ? ''
      : [
          '',
          'This run changes a published procedure; list only what the changed clauses add. Existing rules (for BY_RULE):',
          ...base.rules.map((id) => `- ${id}`),
          'Existing obligations:',
          ...base.obligations.map((id) => `- ${id}`),
          '',
        ].join('\n');
  return fill(PROMPTS.rules.text, {
    OUTLINE: JSON.stringify(summary),
    PATCH_CONTEXT: patch,
    CONTRACTS: contractLines(vocabulary),
    SCHEMA: schemaText('RULES'),
  });
}

/** The model's own items, without citations, as the repair pass sees them. */
export function itemsForRepair(items: RawItems): string {
  const keys = evidenceKeys(items.rules.evidence);
  const strip = <T extends { citations: unknown }>({ citations: _c, ...rest }: T) => rest;
  return JSON.stringify({
    roles: items.outline.roles.map(strip),
    steps: items.outline.steps.map(strip),
    ends: items.outline.ends.map(strip),
    obligations: items.rules.obligations.map(strip),
    evidence: items.rules.evidence.map((e, n) => ({ name: keys[n], ...strip(e) })),
    separations: items.rules.separations.map(strip),
  });
}

export function repairInstruction(
  items: RawItems,
  diagnostics: readonly DraftingDiagnosticView[],
): string {
  const lines = diagnostics
    .slice(0, 30)
    .map(
      (d) =>
        `- ${d.code} at ${d.pointer === '' ? '/' : d.pointer}: ${d.message}${d.fixHint === null ? '' : ` (hint: ${d.fixHint})`}`,
    );
  return fill(PROMPTS.repair.text, {
    ITEMS: itemsForRepair(items),
    DIAGNOSTICS: lines.join('\n'),
    SCHEMA: schemaText('COMPILE_REPAIR'),
  });
}
