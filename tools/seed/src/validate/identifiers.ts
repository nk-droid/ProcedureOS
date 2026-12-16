import { parse } from 'yaml';
import { z } from 'zod';

/**
 * Typed registry of the Northstar demo identifiers (`fixtures/manufacturing/identifiers.yaml`,
 * S19 design §3.6, S19-DR-051). Every value is SYNTHETIC. This module lives in tools/seed because
 * product code must never contain demo identifiers (S19-DR-057).
 */

export const SCOPE_DIMENSIONS = [
  'supplier',
  'supplierSite',
  'receivingPlant',
  'component',
  'revision',
] as const;
export type ScopeDimension = (typeof SCOPE_DIMENSIONS)[number];

/** Register record types (`recordType` logical field, S19 design §3.4.5). */
export const RECORD_TYPES = [
  'QUALIFICATION_REQUEST',
  'NCR',
  'INCOMING_INSPECTION',
  'CAPA',
  'SUPPLIER_PROFILE',
] as const;

const EntityId = z.string().regex(/^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+$/);
const ClauseId = z.string().regex(/^[A-Z][A-Z0-9]{1,9}-\d+(?:\.\d+){1,5}$/);
const Revision = z.string().regex(/^[A-Z0-9]{1,3}$/);
const SourceVersion = z.string().regex(/^v\d+\.\d+$/);
const Text = z.string().min(1).max(500);

const Entity = z.strictObject({ id: EntityId, display: Text, note: Text.optional() });

const Scope = z.strictObject({
  key: EntityId,
  supplier: EntityId,
  supplierSite: EntityId,
  receivingPlant: EntityId,
  component: EntityId,
  revision: Revision,
  baseline: z.literal(true).optional(),
  differsIn: z.array(z.enum(SCOPE_DIMENSIONS)).min(1).optional(),
  usedBy: Text.optional(),
});
export type Scope = z.infer<typeof Scope>;

const Keyed = z.strictObject({ key: EntityId });

export const IdentifierRegistry = z.strictObject({
  schemaVersion: z.literal(1),
  dataOrigin: z.literal('SYNTHETIC'),
  namespace: z.string().regex(/^demo:[a-z][a-z0-9-]{1,31}$/),
  organization: z.strictObject({ id: z.string().regex(/^[A-Z]{2,6}$/), display: Text }),
  plants: z.array(Entity).min(1),
  suppliers: z.array(Entity).min(1),
  supplierSites: z.array(Entity.extend({ supplier: EntityId })).min(1),
  components: z.array(Entity.extend({ revisions: z.array(Revision).min(1) })).min(1),
  batches: z.array(
    Entity.extend({
      supplierSite: EntityId,
      receivingPlant: EntityId,
      component: EntityId,
      revision: Revision,
    }),
  ),
  scopes: z.array(Scope).min(1),
  jiraRecords: z
    .array(
      z.strictObject({
        key: EntityId,
        recordType: z.enum(RECORD_TYPES),
        scope: EntityId.optional(),
        r1: z.boolean().optional(),
        note: Text.optional(),
      }),
    )
    .min(1),
  sources: z.array(
    z.strictObject({ key: EntityId, title: Text, versions: z.array(SourceVersion).min(1) }),
  ),
  clauses: z.array(z.strictObject({ id: ClauseId, since: SourceVersion })),
  fixtures: z.array(
    Keyed.extend({ variants: z.array(z.string().regex(/^[A-Z][A-Z0-9-]*$/)).optional() }),
  ),
  runs: z.array(Keyed.extend({ request: EntityId, scope: EntityId })),
  comparisons: z.array(Keyed),
  compileFailures: z.array(Keyed),
});
export type IdentifierRegistry = z.infer<typeof IdentifierRegistry>;

export const IDENTIFIER_KINDS = [
  'plant',
  'supplier',
  'supplierSite',
  'component',
  'componentRevision',
  'batch',
  'scope',
  'jiraRecord',
  'source',
  'clause',
  'fixture',
  'run',
  'comparison',
  'compileFailure',
] as const;
export type IdentifierKind = (typeof IDENTIFIER_KINDS)[number];

/** Every declared identifier with the kinds that declare it. */
export type IdentifierIndex = ReadonlyMap<string, readonly IdentifierKind[]>;

export type RegistryIssue = { code: 'REGISTRY_INVALID'; message: string };

export function parseRegistry(text: string): IdentifierRegistry {
  return IdentifierRegistry.parse(parse(text));
}

export function buildIndex(reg: IdentifierRegistry): IdentifierIndex {
  const index = new Map<string, IdentifierKind[]>();
  const add = (id: string, kind: IdentifierKind): void => {
    index.set(id, [...(index.get(id) ?? []), kind]);
  };
  reg.plants.forEach((e) => {
    add(e.id, 'plant');
  });
  reg.suppliers.forEach((e) => {
    add(e.id, 'supplier');
  });
  reg.supplierSites.forEach((e) => {
    add(e.id, 'supplierSite');
  });
  reg.components.forEach((e) => {
    add(e.id, 'component');
    // Canonical revision IDs (`<component>/<revision>`) of the subject mappings (T19-017).
    e.revisions.forEach((r) => {
      add(`${e.id}/${r}`, 'componentRevision');
    });
  });
  reg.batches.forEach((e) => {
    add(e.id, 'batch');
  });
  reg.scopes.forEach((e) => {
    add(e.key, 'scope');
  });
  reg.jiraRecords.forEach((e) => {
    add(e.key, 'jiraRecord');
  });
  reg.sources.forEach((e) => {
    add(e.key, 'source');
  });
  reg.clauses.forEach((e) => {
    add(e.id, 'clause');
  });
  for (const f of reg.fixtures) {
    add(f.key, 'fixture');
    for (const v of f.variants ?? []) add(`${f.key}/${v}`, 'fixture');
  }
  reg.runs.forEach((e) => {
    add(e.key, 'run');
  });
  reg.comparisons.forEach((e) => {
    add(e.key, 'comparison');
  });
  reg.compileFailures.forEach((e) => {
    add(e.key, 'compileFailure');
  });
  return index;
}

/** Dimensions in which `scope` differs from `baseline`. */
export function differingDimensions(scope: Scope, baseline: Scope): ScopeDimension[] {
  return SCOPE_DIMENSIONS.filter((d) => scope[d] !== baseline[d]);
}

/** Internal consistency of the registry: references resolve and scopes are well formed. */
export function checkRegistry(reg: IdentifierRegistry): RegistryIssue[] {
  const issues: string[] = [];
  const index = buildIndex(reg);
  for (const [id, kinds] of index) {
    const unique = new Set(kinds);
    if (unique.size !== kinds.length) issues.push(`${id} is declared twice as ${kinds.join(', ')}`);
    // A supplier and its SUPPLIER_PROFILE record share one identifier; nothing else may.
    const profile = reg.jiraRecords.find((r) => r.key === id)?.recordType === 'SUPPLIER_PROFILE';
    const allowed = profile && unique.size === 2 && unique.has('supplier');
    if (unique.size > 1 && !allowed) issues.push(`${id} is declared as ${[...unique].join(', ')}`);
  }
  const has = (id: string, kind: IdentifierKind): boolean => index.get(id)?.includes(kind) ?? false;
  const siteSupplier = new Map(reg.supplierSites.map((s) => [s.id, s.supplier]));
  const revisions = new Map(reg.components.map((c) => [c.id, c.revisions]));
  const checkRefs = (
    owner: string,
    ref: { supplierSite: string; receivingPlant: string; component: string; revision: string },
  ): void => {
    if (!has(ref.supplierSite, 'supplierSite'))
      issues.push(`${owner}: unknown supplier site ${ref.supplierSite}`);
    if (!has(ref.receivingPlant, 'plant'))
      issues.push(`${owner}: unknown plant ${ref.receivingPlant}`);
    if (!revisions.get(ref.component)?.includes(ref.revision))
      issues.push(`${owner}: ${ref.component} has no revision ${ref.revision}`);
  };
  for (const s of reg.supplierSites)
    if (!has(s.supplier, 'supplier')) issues.push(`${s.id}: unknown supplier ${s.supplier}`);
  for (const b of reg.batches) checkRefs(b.id, b);
  for (const s of reg.scopes) {
    checkRefs(s.key, s);
    if (siteSupplier.get(s.supplierSite) !== s.supplier)
      issues.push(`${s.key}: site ${s.supplierSite} does not belong to ${s.supplier}`);
  }
  const baselines = reg.scopes.filter((s) => s.baseline === true);
  const [baseline] = baselines;
  if (baselines.length !== 1 || baseline === undefined) {
    issues.push(`exactly one baseline scope is required, found ${String(baselines.length)}`);
  } else {
    for (const s of reg.scopes) {
      if (s === baseline) continue;
      const actual = differingDimensions(s, baseline).join(',');
      const declared = [...(s.differsIn ?? [])].sort(byDimension).join(',');
      if (actual !== declared)
        issues.push(
          `${s.key}: differs from ${baseline.key} in [${actual}], declared [${declared}]`,
        );
    }
  }
  const scopeKeys = new Map(reg.scopes.map((s) => [s.key, s]));
  for (const r of reg.jiraRecords) {
    if (r.recordType === 'QUALIFICATION_REQUEST' && r.scope === undefined)
      issues.push(`${r.key}: a qualification request needs a scope`);
    if (r.scope !== undefined && !scopeKeys.has(r.scope))
      issues.push(`${r.key}: unknown scope ${r.scope}`);
  }
  const sourceVersions = new Set(reg.sources.flatMap((s) => s.versions));
  for (const c of reg.clauses)
    if (!sourceVersions.has(c.since)) issues.push(`${c.id}: unknown source version ${c.since}`);
  for (const run of reg.runs) {
    const request = reg.jiraRecords.find((r) => r.key === run.request);
    if (request?.recordType !== 'QUALIFICATION_REQUEST')
      issues.push(`${run.key}: ${run.request} is not a qualification request`);
    else if (request.scope !== run.scope)
      issues.push(`${run.key}: scope ${run.scope} differs from ${run.request} scope`);
  }
  return issues.map((message) => ({ code: 'REGISTRY_INVALID', message }));
}

function byDimension(a: ScopeDimension, b: ScopeDimension): number {
  return SCOPE_DIMENSIONS.indexOf(a) - SCOPE_DIMENSIONS.indexOf(b);
}
