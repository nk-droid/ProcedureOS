import type { ScopeDimension } from '@procedureos/contracts';

/*
 * The canonical kinds of the qualification scope dimensions (S19 register mapping
 * `jira-quality-register@1.0.0`, `scopeDimension`): what S05 resolves a run's scope over. A
 * component revision is canonical as `<component>/<revision>`, e.g. `BRK-17/C`, the form
 * `scopeIdentity` splits again.
 */

const KINDS = {
  supplier: 'SUPPLIER',
  supplierSite: 'SUPPLIER_SITE',
  receivingPlant: 'RECEIVING_PLANT',
  component: 'COMPONENT',
  revision: 'COMPONENT_REVISION',
} as const satisfies Readonly<Record<string, ScopeDimension['canonicalKind']>>;

/**
 * The scope dimensions of bound values (dimension → value); a dimension without a string value,
 * or one this package does not define, is left out, so the scope resolves incomplete.
 */
export function scopeDimensionsOf(
  values: Readonly<Record<string, unknown>>,
): readonly ScopeDimension[] {
  const out: ScopeDimension[] = [];
  for (const [dimension, canonicalKind] of Object.entries(KINDS)) {
    const value = values[dimension];
    if (typeof value !== 'string' || value === '') continue;
    const component = values['component'];
    const canonicalId =
      dimension === 'revision' && typeof component === 'string' && component !== ''
        ? `${component}/${value}`
        : value;
    out.push({ dimension, canonicalKind, canonicalId });
  }
  return out;
}

/**
 * The canonical form of one scope value read from a register record: a revision is
 * `<component>/<revision>` (the record holds the bare revision, e.g. `C`), every other dimension
 * is as recorded. A revision already in canonical form, or a record without a component, stays as
 * recorded.
 */
export function canonicalRecordScopeValue(
  dimension: string,
  value: string,
  recordValues: Readonly<Record<string, string | null>>,
): string {
  const component = recordValues['component'];
  return dimension === 'revision' &&
    !value.includes('/') &&
    typeof component === 'string' &&
    component !== ''
    ? `${component}/${value}`
    : value;
}
