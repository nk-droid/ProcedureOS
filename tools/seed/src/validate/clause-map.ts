import { ClauseReviewStatus } from '@procedureos/contracts';
import { parse } from 'yaml';
import { z } from 'zod';
import type { ValidationIssue } from './cross-refs.js';
import type { ContentCheck } from './cross-refs.js';
import {
  operativeKeywords,
  storageBlocks,
  wellFormednessErrors,
  type StorageBlock,
} from './storage.js';

/**
 * Clause maps for the Northstar SOP (T19-013/T19-014). `ClauseTarget` mirrors S04 design §3.7;
 * it is defined here until the S04 source contracts land in @procedureos/contracts.
 */

export const CLAUSE_TARGET_KINDS = [
  'RULE',
  'OBLIGATION',
  'INSTRUCTION',
  'NODE',
  'EVIDENCE_CONTRACT',
  'CONTEXT_FACT',
  'ROLE',
] as const;

const ClauseTarget = z.strictObject({
  kind: z.enum(CLAUSE_TARGET_KINDS),
  elementKey: z.string().regex(/^[a-z][a-zA-Z0-9_]{0,63}$/), // S04-DR-061
  pdlPath: z.string().min(1).max(512).optional(),
});
const Rationale = z.string().min(10).max(2000); // S04-DR-062

export const CLAUSE_CHANGES = ['UNCHANGED', 'EDITORIAL', 'MODIFIED', 'ADDED'] as const;

const ClauseEntry = z.strictObject({
  clause: z.string(),
  anchor: z.string(),
  heading: z.string().min(1),
  material: z.boolean(),
  status: ClauseReviewStatus.exclude(['UNREVIEWED']),
  targets: z.array(ClauseTarget).max(20).default([]),
  rationale: Rationale.optional(),
  initialStatus: z.literal('UNRESOLVED').optional(),
  initialRationale: Rationale.optional(),
  artifacts: z.array(z.string().regex(/^[a-z][a-z-]*:[a-z0-9.-]+@\d+\.\d+\.\d+$/)).optional(),
  /** Expected S04 lineage result against the predecessor version (S04-DR-040). */
  change: z.enum(CLAUSE_CHANGES).optional(),
});
export type ClauseEntry = z.infer<typeof ClauseEntry>;

export const ClauseMap = z.strictObject({
  schemaVersion: z.literal(1),
  source: z.string(),
  version: z.string().regex(/^v\d+\.\d+$/),
  storage: z.string().regex(/^[\w.-]+\.storage\.xml$/),
  procedure: z.string().regex(/^[a-z][a-z.-]*@\d+\.\d+\.\d+$/),
  predecessor: z
    .string()
    .regex(/^clause-map\.v\d+\.\d+\.yaml$/)
    .optional(),
  clauseIdPattern: z.literal('S04_DEFAULT'),
  clauses: z.array(ClauseEntry).min(1),
  derivedClauses: z.array(
    z.strictObject({
      textStartsWith: z.string().min(3),
      status: z.literal('OUT_OF_SCOPE'),
      rationale: Rationale,
    }),
  ),
});
export type ClauseMap = z.infer<typeof ClauseMap>;

/** S04-DR-061 status/target validity for one reviewed entry. */
export function ledgerErrors(e: ClauseEntry): string[] {
  const kinds = new Set(e.targets.map((t) => t.kind));
  const errors: string[] = [];
  switch (e.status) {
    case 'MAPPED_RULE':
      if (!kinds.has('RULE')) errors.push('MAPPED_RULE needs a RULE target');
      break;
    case 'MAPPED_OBLIGATION':
      if (!kinds.has('OBLIGATION')) errors.push('MAPPED_OBLIGATION needs an OBLIGATION target');
      break;
    case 'MAPPED_INSTRUCTION':
      if (![...kinds].some((k) => k !== 'RULE' && k !== 'OBLIGATION'))
        errors.push(
          'MAPPED_INSTRUCTION needs a NODE, INSTRUCTION, EVIDENCE_CONTRACT, ROLE or CONTEXT_FACT target',
        );
      break;
    case 'UNRESOLVED':
      if (e.rationale === undefined) errors.push('UNRESOLVED needs a rationale');
      break;
    case 'OUT_OF_SCOPE':
      if (e.rationale === undefined) errors.push('OUT_OF_SCOPE needs a rationale');
      if (e.targets.length > 0) errors.push('OUT_OF_SCOPE takes no targets');
      break;
  }
  if (e.initialStatus !== undefined && e.initialRationale === undefined)
    errors.push('an initial UNRESOLVED status needs its rationale');
  if (e.anchor !== `id:${e.clause}`) errors.push(`anchor must be id:${e.clause} (S04-DR-032)`);
  return errors;
}

/** Non-heading blocks outside every explicit-ID clause: S04 makes each a derived clause. */
export function derivedBlocks(blocks: readonly StorageBlock[]): StorageBlock[] {
  const out: StorageBlock[] = [];
  let openLevel: number | null = null; // level of the open explicit-ID heading clause
  let openList = false;
  for (const b of blocks) {
    if (b.kind === 'HEADING') {
      if (b.explicitId !== null) openLevel = b.level;
      else if (openLevel !== null && (b.level ?? 0) <= openLevel) openLevel = null;
      openList = false;
      continue;
    }
    if (b.explicitId !== null) openList = true;
    else if (openLevel === null && !openList) out.push(b);
  }
  return out;
}

const versionNumber = (v: string): number => Number(v.slice(1));

/** Text of each explicit-ID heading clause: the heading plus the blocks it absorbs (S04-DR-031a). */
export function clauseTexts(blocks: readonly StorageBlock[]): Map<string, string> {
  const texts = new Map<string, string[]>();
  let open: { id: string; level: number } | null = null;
  for (const b of blocks) {
    if (b.kind === 'HEADING') {
      if (b.explicitId !== null) {
        open = { id: b.explicitId, level: b.level ?? 0 };
        texts.set(b.explicitId, [b.text]);
      } else if (open !== null && (b.level ?? 0) <= open.level) open = null;
    } else if (open !== null) texts.get(open.id)?.push(b.text);
  }
  return new Map([...texts].map(([id, parts]) => [id, parts.join('\n')]));
}

/** S04-DR-036 loose form: lower case, punctuation and whitespace removed. */
export const looseText = (t: string): string => t.toLowerCase().replace(/[\p{P}\s]/gu, '');

/** Expected S04 lineage kind of each clause of `next` against `prev` (explicit-ID stage only). */
export function clauseChanges(
  prev: ReadonlyMap<string, string>,
  next: ReadonlyMap<string, string>,
): Map<string, (typeof CLAUSE_CHANGES)[number] | 'REMOVED'> {
  const out = new Map<string, (typeof CLAUSE_CHANGES)[number] | 'REMOVED'>();
  for (const [id, text] of next) {
    const before = prev.get(id);
    out.set(
      id,
      before === undefined
        ? 'ADDED'
        : before === text
          ? 'UNCHANGED'
          : looseText(before) === looseText(text)
            ? 'EDITORIAL'
            : 'MODIFIED',
    );
  }
  for (const id of prev.keys()) if (!next.has(id)) out.set(id, 'REMOVED');
  return out;
}

export const clauseMapCheck: ContentCheck = ({ files, registry }) => {
  const issues: ValidationIssue[] = [];
  for (const [path, text] of files) {
    if (!/\/clause-map\.v\d+\.\d+\.yaml$/.test(path)) continue;
    const fail = (message: string, code: ValidationIssue['code'] = 'CONTENT_INVALID'): void => {
      issues.push({ code, file: path, line: null, message });
    };
    const parsed = ClauseMap.safeParse(parse(text));
    if (!parsed.success) {
      fail(`clause map invalid: ${z.prettifyError(parsed.error)}`);
      continue;
    }
    const map = parsed.data;
    const dir = path.slice(0, path.lastIndexOf('/'));
    const storagePath = `${dir}/${map.storage}`;
    const xml = files.get(storagePath);
    if (xml === undefined) {
      fail(`storage page ${map.storage} does not exist`, 'FILE_MISSING');
      continue;
    }
    for (const e of wellFormednessErrors(xml)) fail(`${map.storage}: ${e}`);
    const source = registry.sources.find((s) => s.key === map.source);
    if (source?.versions.includes(map.version) !== true)
      fail(`${map.source} ${map.version} is not declared in identifiers.yaml`);

    const blocks = storageBlocks(xml);
    for (const b of blocks)
      if (b.kind !== 'HEADING' && b.explicitId !== null)
        fail(`${map.storage}: ${b.kind} starts with clause ID ${b.explicitId}; use a heading`);
    const headings = blocks.filter((b) => b.kind === 'HEADING' && b.explicitId !== null);
    const pageIds = headings.map((h) => h.explicitId ?? '');
    const mapIds = map.clauses.map((c) => c.clause);
    if (pageIds.join(' ') !== mapIds.join(' '))
      fail(`clause order differs: page [${pageIds.join(' ')}], map [${mapIds.join(' ')}]`);
    if (new Set(pageIds).size !== pageIds.length)
      fail('duplicate clause IDs on the page (S04-DR-035)');
    const expected = registry.clauses
      .filter((c) => versionNumber(c.since) <= versionNumber(map.version))
      .map((c) => c.id);
    const missing = expected.filter((id) => !mapIds.includes(id));
    if (missing.length > 0)
      fail(`declared clauses missing from ${map.version}: ${missing.join(' ')}`);
    for (const entry of map.clauses) {
      const declared = registry.clauses.find((c) => c.id === entry.clause);
      if (declared === undefined) fail(`${entry.clause} is not declared in identifiers.yaml`);
      else if (versionNumber(declared.since) > versionNumber(map.version))
        fail(`${entry.clause} is declared since ${declared.since}`);
      const heading = headings.find((h) => h.explicitId === entry.clause);
      if (heading !== undefined && heading.text !== `${entry.clause} ${entry.heading}`)
        fail(`${entry.clause}: heading on the page is "${heading.text}"`);
      for (const e of ledgerErrors(entry)) fail(`${entry.clause}: ${e}`);
    }
    for (const b of derivedBlocks(blocks)) {
      const matches = map.derivedClauses.filter((d) => b.text.startsWith(d.textStartsWith));
      if (matches.length !== 1) fail(`derived clause "${b.text.slice(0, 40)}" needs one entry`);
      const words = operativeKeywords(b.text);
      if (words.length > 0)
        fail(`derived clause "${b.text.slice(0, 40)}" has operative keywords: ${words.join(', ')}`);
    }
    if (map.predecessor !== undefined) {
      const prevMap = ClauseMap.safeParse(parse(files.get(`${dir}/${map.predecessor}`) ?? ''));
      const prevXml = prevMap.success ? files.get(`${dir}/${prevMap.data.storage}`) : undefined;
      if (!prevMap.success || prevXml === undefined) {
        fail(`predecessor ${map.predecessor} or its page is missing or invalid`);
      } else {
        const prevBlocks = storageBlocks(prevXml);
        const changes = clauseChanges(clauseTexts(prevBlocks), clauseTexts(blocks));
        for (const [id, kind] of changes) {
          const declared = map.clauses.find((c) => c.clause === id)?.change;
          if (kind === 'REMOVED') fail(`${id} was removed; clause IDs must stay stable`);
          else if (declared !== kind)
            fail(`${id}: S04 would classify it ${kind}, map says ${String(declared)}`);
        }
        const derived = (bs: StorageBlock[]): string =>
          derivedBlocks(bs)
            .map((b) => b.text)
            .join('\n');
        if (derived(prevBlocks) !== derived(blocks)) fail('derived (non-ID) clauses changed');
      }
    }
    const synthetic = blocks.some(
      (b) =>
        b.text.includes('SYNTHETIC — Northstar demo') &&
        b.text.includes('120 seconds') &&
        b.text.includes('7 days') &&
        b.text.includes('synthetic sample policy'),
    );
    if (!synthetic)
      fail(
        `${map.storage}: no banner stating that 120 seconds and 7 days are synthetic sample policy`,
      );
  }
  return issues;
};
