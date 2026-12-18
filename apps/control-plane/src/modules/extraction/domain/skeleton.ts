import type { DraftItems } from './assemble.js';
import { EMPTY_ITEMS } from './assemble.js';
import type { DraftingClause, RefClause } from './clauses.js';
import type { Grounded, GroundedRef } from './grounding.js';
import type { ReviewItemInput } from './review-items.js';
import type { RoleItem, StepItem } from '../schemas/passes.js';

/*
 * The skeleton draft (no model): one task per source section, in source order, each citing the
 * clauses of its section, all performed by one placeholder role. It is what a person would start
 * from by hand; every element says what still has to be decided. Used on request and whenever the
 * AI path is unavailable (no key, daily cap, provider failure).
 */

export const SKELETON_ROLE = 'performer';
const MAX_STEPS = 40;

type Section = { readonly title: string; readonly clauses: RefClause[] };

function sectionsOf(clauses: readonly RefClause[]): Section[] {
  const sections: Section[] = [];
  const byKey = new Map<string, Section>();
  for (const clause of clauses) {
    if (clause.operative === 'INFORMATIVE') continue;
    // A clause with its own ID is its own step; others group under their first heading.
    const title = clause.label ?? clause.headingPath[0] ?? 'Untitled section';
    const key = clause.label === null ? `h:${title}` : `c:${clause.clauseId}`;
    let section = byKey.get(key);
    if (section === undefined) {
      section = { title, clauses: [] };
      byKey.set(key, section);
      sections.push(section);
    }
    section.clauses.push(clause);
  }
  if (sections.length <= MAX_STEPS) return sections;
  // Too many: merge the tail into the last step so the draft stays reviewable.
  const head = sections.slice(0, MAX_STEPS - 1);
  const tail = sections.slice(MAX_STEPS - 1);
  head.push({ title: 'Remaining sections', clauses: tail.flatMap((s) => s.clauses) });
  return head;
}

function stepName(section: Section): string {
  const clause = section.clauses[0];
  const heading = clause?.headingPath.at(-1);
  const name =
    clause?.label !== null && clause?.label !== undefined && heading !== undefined
      ? `${clause.label} ${heading}`
      : section.title;
  return name.slice(0, 120);
}

function refsOf(clauses: readonly DraftingClause[]): GroundedRef[] {
  return clauses.slice(0, 50).map((c) => ({
    clauseId: c.clauseId,
    anchor: c.anchor,
    ref: '',
    verification: 'VERIFIED',
  }));
}

export type Skeleton = { readonly items: DraftItems; readonly reviews: ReviewItemInput[] };

export function skeletonItems(clauses: readonly RefClause[]): Skeleton {
  const sections = sectionsOf(clauses);
  if (sections.length === 0) return { items: EMPTY_ITEMS, reviews: [] };
  const role: Grounded<RoleItem> = {
    key: SKELETON_ROLE,
    label: 'Performer (to be chosen)',
    mappingKey: null,
    citations: [],
    grounding: 'INFERRED_INTERPRETATION',
    itemId: `role:${SKELETON_ROLE}`,
    refs: refsOf(sections.flatMap((s) => s.clauses).slice(0, 1)),
    flagged: false,
  };
  const reviews: ReviewItemInput[] = [];
  const steps = sections.map((section, n): Grounded<StepItem> => {
    const key = `section${String(n + 1).padStart(2, '0')}`;
    const itemId = `step:${key}`;
    reviews.push({
      kind: 'SKELETON_PLACEHOLDER',
      severity: 'BLOCKING',
      code: 'SKELETON_STEP',
      clauseIds: section.clauses.map((c) => c.clauseId).slice(0, 50),
      item: itemId,
      detail:
        'Placeholder task for this section: choose the step type, role, evidence and conditions.',
    });
    return {
      key,
      name: stepName(section),
      instructions: null,
      kind: 'HUMAN_TASK',
      roleKey: SKELETON_ROLE,
      after: null,
      branches: [],
      citations: [],
      grounding: 'EXPLICIT_SOURCE',
      itemId,
      refs: refsOf(section.clauses),
      flagged: false,
    };
  });
  return { items: { ...EMPTY_ITEMS, roles: [role], steps }, reviews };
}
