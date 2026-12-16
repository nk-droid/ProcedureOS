import {
  appendPointer,
  parseKeyRef,
  parseVersionedRef,
  type VersionedRefKind,
} from '@procedureos/pdl';

/** One use of a versioned reference in the document. */
export type ReferenceUse = {
  readonly ref: string;
  readonly kind: VersionedRefKind;
  readonly pointer: string;
};

export type ImportRequest = {
  readonly package: string;
  readonly version: string;
  readonly integrity: string;
  readonly pointer: string;
};

/** Everything the resolution environment must answer for a document (T06-018). */
export type ReferenceRequest = {
  readonly imports: readonly ImportRequest[];
  /** Every versioned-reference use, in document order. */
  readonly uses: readonly ReferenceUse[];
  /** Distinct refs per kind, sorted. */
  readonly refs: Readonly<Partial<Record<VersionedRefKind, readonly string[]>>>;
  /** Tenant-dependent inputs: diagnostics only, never part of IR or hashes. */
  readonly clauseAnchors: readonly string[];
  readonly roleMappingKeys: readonly string[];
};

/** Prose and extension subtrees hold no references. */
const SKIPPED_KEYS = new Set([
  'name',
  'description',
  'label',
  'help',
  'text',
  'title',
  'metadata',
  'i18n',
]);

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Pure reference collection over a (possibly partial) document. */
export function collectReferences(document: unknown): ReferenceRequest {
  const uses: ReferenceUse[] = [];
  const anchors = new Set<string>();
  const roleKeys = new Set<string>();
  const visit = (value: unknown, pointer: string) => {
    if (typeof value === 'string') {
      const versioned = parseVersionedRef(value);
      if (versioned.ok) {
        uses.push({ ref: value, kind: versioned.ref.kind, pointer });
        return;
      }
      const keyed = parseKeyRef(value);
      if (keyed.ok && keyed.ref.kind === 'source-clause') anchors.add(keyed.ref.key);
      if (keyed.ok && keyed.ref.kind === 'role-mapping') roleKeys.add(keyed.ref.key);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((item: unknown, index) => {
        visit(item, appendPointer(pointer, index));
      });
      return;
    }
    if (!isRecord(value)) return;
    for (const [key, item] of Object.entries(value)) {
      if (SKIPPED_KEYS.has(key) || key.startsWith('x-')) continue;
      visit(item, appendPointer(pointer, key));
    }
  };
  const root = isRecord(document) ? document : {};
  for (const [key, item] of Object.entries(root)) {
    if (key !== 'imports' && !SKIPPED_KEYS.has(key) && !key.startsWith('x-')) {
      visit(item, appendPointer('', key));
    }
  }
  const imports: ImportRequest[] = [];
  const declared = root['imports'];
  if (Array.isArray(declared)) {
    declared.forEach((entry: unknown, index) => {
      if (!isRecord(entry)) return;
      const { package: name, version, integrity } = entry;
      if (
        typeof name === 'string' &&
        typeof version === 'string' &&
        typeof integrity === 'string'
      ) {
        imports.push({ package: name, version, integrity, pointer: `/imports/${String(index)}` });
      }
    });
  }
  const refs: Partial<Record<VersionedRefKind, string[]>> = {};
  for (const use of uses) (refs[use.kind] ??= []).push(use.ref);
  for (const kind of Object.keys(refs) as VersionedRefKind[]) {
    refs[kind] = [...new Set(refs[kind])].sort();
  }
  return {
    imports,
    uses,
    refs,
    clauseAnchors: [...anchors].sort(),
    roleMappingKeys: [...roleKeys].sort(),
  };
}
