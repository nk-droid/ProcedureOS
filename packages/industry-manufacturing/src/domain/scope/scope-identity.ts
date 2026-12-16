import { sha256Canonical } from '@procedureos/contracts';
import type {
  ExecutionScopeDimension,
  QualificationSubjectKind,
  ScopeIdentity,
} from '@procedureos/contracts';

/*
 * The identity of a qualification scope (S13-DR-002): supplier legal entity, supplier site,
 * receiving plant and subject (component revision, family or process), bound to the tenant. In R1
 * the dimensions come from the execution's context snapshot (PRG-DEC-02); the full resolver
 * (T13-005..008) replaces that source later without changing the identity.
 */

const SUBJECT_KINDS = ['COMPONENT_REVISION', 'COMPONENT_FAMILY', 'MANUFACTURING_PROCESS'] as const;

/** Splits a canonical component revision `<component>/<revision>`, e.g. `BRK-17/C`. */
function componentRevision(id: string): { subjectId: string; subjectRevision: string | null } {
  const slash = id.lastIndexOf('/');
  return slash <= 0 || slash === id.length - 1
    ? { subjectId: id, subjectRevision: null }
    : { subjectId: id.slice(0, slash), subjectRevision: id.slice(slash + 1) };
}

export function scopeIdentity(
  tenantId: string,
  dimensions: readonly ExecutionScopeDimension[],
  declaredKind: QualificationSubjectKind | null = null,
): ScopeIdentity {
  const of = (kind: string) =>
    dimensions.find((d) => d.canonicalKind === kind)?.canonicalId ?? null;
  const subjectKind =
    declaredKind ?? SUBJECT_KINDS.find((kind) => of(kind) !== null) ?? 'COMPONENT_REVISION';
  const subject = of(subjectKind);
  const { subjectId, subjectRevision } =
    subject === null
      ? { subjectId: null, subjectRevision: null }
      : subjectKind === 'COMPONENT_REVISION'
        ? componentRevision(subject)
        : { subjectId: subject, subjectRevision: null };
  const identity = {
    supplierLegalEntityId: of('SUPPLIER'),
    supplierSiteId: of('SUPPLIER_SITE'),
    receivingPlantId: of('RECEIVING_PLANT'),
    subjectKind,
    subjectId,
    subjectRevision,
  };
  return {
    identityKey: sha256Canonical({
      schema: 'qualification-scope-identity@1',
      tenantId,
      ...identity,
    }),
    ...identity,
  };
}

/** Every identity dimension is present (the `RESOLVED` condition of `qualification_scopes`). */
export function identityComplete(identity: ScopeIdentity): boolean {
  return (
    identity.supplierLegalEntityId !== null &&
    identity.supplierSiteId !== null &&
    identity.receivingPlantId !== null &&
    identity.subjectId !== null &&
    (identity.subjectKind !== 'COMPONENT_REVISION' || identity.subjectRevision !== null)
  );
}
