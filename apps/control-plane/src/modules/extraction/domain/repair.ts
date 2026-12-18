import type { z } from 'zod';
import type { ItemPatch, OutlineOutput, RulesOutput } from '../schemas/passes.js';
import {
  EndItem,
  EvidenceItem,
  ObligationItem,
  RoleItem,
  SeparationItem,
  StepItem,
} from '../schemas/passes.js';

/*
 * Compile-repair patches (S07 design §5.9, pure): the model answers compile diagnostics with
 * changes to items, never to PDL. A patch replaces fields of one item (the result must still fit
 * the item's schema) or removes it; a patch that names no item or does not fit is ignored and
 * counted. Grounding runs again on the patched items, so a patch cannot smuggle in an uncited item.
 */

export type RawItems = { readonly outline: OutlineOutput; readonly rules: RulesOutput };

export type PatchOutcome = {
  readonly items: RawItems;
  readonly applied: number;
  readonly ignored: number;
};

type Keyed = { readonly key: string };

const FIXED_FIELDS: ReadonlySet<string> = new Set(['key', 'citations']);

function patchList<T extends object>(
  list: readonly T[],
  name: (item: T, n: number) => string,
  schema: z.ZodType<T>,
  patch: ItemPatch,
): T[] | null {
  const at = list.findIndex((item, n) => name(item, n) === patch.key);
  if (at < 0) return null;
  if (patch.op === 'remove') return list.filter((_, n) => n !== at);
  if (patch.fields === null) return null;
  // Keys and citations are not the model's to change in a repair.
  const fields = Object.fromEntries(
    Object.entries(patch.fields).filter(([name]) => !FIXED_FIELDS.has(name)),
  );
  const parsed = schema.safeParse({ ...list[at], ...fields });
  if (!parsed.success) return null;
  return list.map((item, n) => (n === at ? parsed.data : item));
}

/** Evidence items are named `<stepKey>#<n>`, n counted per step from 1 in listed order. */
export function evidenceKeys(evidence: readonly { readonly stepKey: string }[]): string[] {
  const seen = new Map<string, number>();
  return evidence.map((e) => {
    const n = (seen.get(e.stepKey) ?? 0) + 1;
    seen.set(e.stepKey, n);
    return `${e.stepKey}#${String(n)}`;
  });
}

const byKey = (item: Keyed) => item.key;

export function applyRepairPatches(items: RawItems, patches: readonly ItemPatch[]): PatchOutcome {
  let { outline, rules } = items;
  let applied = 0;
  let ignored = 0;
  for (const patch of patches) {
    let changed = false;
    switch (patch.itemKind) {
      case 'role': {
        const next = patchList(outline.roles, byKey, RoleItem, patch);
        if (next !== null) [outline, changed] = [{ ...outline, roles: next }, true];
        break;
      }
      case 'step': {
        const next = patchList(outline.steps, byKey, StepItem, patch);
        if (next !== null) [outline, changed] = [{ ...outline, steps: next }, true];
        break;
      }
      case 'end': {
        const next = patchList(outline.ends, byKey, EndItem, patch);
        if (next !== null) [outline, changed] = [{ ...outline, ends: next }, true];
        break;
      }
      case 'obligation': {
        const next = patchList(rules.obligations, byKey, ObligationItem, patch);
        if (next !== null) [rules, changed] = [{ ...rules, obligations: next }, true];
        break;
      }
      case 'evidence': {
        const keys = evidenceKeys(rules.evidence);
        const next = patchList(rules.evidence, (_, n) => keys[n] ?? '', EvidenceItem, patch);
        if (next !== null) [rules, changed] = [{ ...rules, evidence: next }, true];
        break;
      }
      case 'separation': {
        const next = patchList(rules.separations, byKey, SeparationItem, patch);
        if (next !== null) [rules, changed] = [{ ...rules, separations: next }, true];
        break;
      }
    }
    if (changed) applied += 1;
    else ignored += 1;
  }
  return { items: { outline, rules }, applied, ignored };
}
