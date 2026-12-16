import type {
  ContextSnapshot,
  DecisionInputExclusionReason,
  FactFieldValue,
  FactState,
  RuntimeTypedValue,
  TypedDecisionInput,
} from '@procedureos/contracts';
import { toTypedValue } from '@procedureos/pdl';
import type { ExprType } from '@procedureos/pdl';
import type { RuntimeFactField, RuntimeIr } from '../types/ir-view.js';

/*
 * Typed decision inputs (T10-006, design §5.5.2, S10-DR-021/022, CDR-006, INV-05). Every declared
 * fact field becomes one input; anything not authoritative, not verified, not covered or not
 * known is `unknown` with `value: null`, never `false`, `0` or "no open issues". Run inputs are
 * `USER_PROVIDED` values validated at start.
 */

/** What the input builder reads from an S05 snapshot. */
export type DecisionSnapshot = Pick<
  ContextSnapshot,
  'id' | 'hash' | 'facts' | 'sources' | 'evaluation'
>;

/** Run inputs by name, as stored in `execution_variables` (source `INPUT`). */
export type RunInputValues = Readonly<Record<string, RuntimeTypedValue | null>>;

/** The binding root of run inputs in IR expressions. */
export const INPUTS_ROOT = 'inputs';

const NULL: RuntimeTypedValue = { t: 'null' };

const MAX_FACT_IDS = 256;
const MAX_SOURCE_REFS = 64;

/** A typed value as plain JSON, for the decision record. */
export function plainOf(value: RuntimeTypedValue): unknown {
  if (value.t === 'null') return null;
  if (value.t === 'array') return value.v.map(plainOf);
  if (value.t === 'object') {
    return Object.fromEntries(Object.entries(value.v).map(([k, v]) => [k, plainOf(v)]));
  }
  return value.v;
}

/** `false`, zero or an empty list: a claim of absence that needs coverage (S10-DR-021). */
function isNegative(value: unknown): boolean {
  return value === false || value === 0 || (Array.isArray(value) && value.length === 0);
}

/**
 * The fact's sources all reported complete coverage within their declared scope and returned
 * untruncated results. A fact without source references relies on every `REQUIRED` source.
 */
function coverageOk(snapshot: DecisionSnapshot, field: FactFieldValue): boolean {
  const keys = new Set(field.sourceRefs.map((ref) => ref.sourceKey));
  const relevant = snapshot.sources.filter((source) =>
    keys.size === 0 ? source.role === 'REQUIRED' : keys.has(source.sourceKey),
  );
  return (
    relevant.length > 0 &&
    relevant.every((s) => s.coverage === 'COMPLETE_WITHIN_DECLARED_SCOPE' && !s.truncated)
  );
}

const STATE_OF_NULL: Readonly<Partial<Record<FactFieldValue['valueState'], FactState>>> = {
  NULL_UNKNOWN: 'unknown',
  NULL_CONFLICT: 'conflict',
  NULL_STALE: 'stale',
};

function unknownInput(
  name: string,
  type: string,
  reason: DecisionInputExclusionReason | null,
  field: FactFieldValue | null,
  state: FactState = 'unknown',
): TypedDecisionInput {
  return {
    name,
    type,
    value: null,
    state,
    factIds: field === null ? [] : factIdsOf(field),
    sourceRefs: field === null ? [] : sourceRefsOf(field),
    provenanceClass: field?.provenanceClass ?? 'UNVERIFIED_EXTERNAL',
    verificationStatus: field?.verificationStatus ?? 'NOT_VERIFIABLE',
    queryMethods: field === null ? [] : [...new Set(field.queryMethods)],
    ...(reason === null ? {} : { exclusionReason: reason }),
  };
}

const factIdsOf = (field: FactFieldValue): string[] =>
  [...new Set(field.sourceRefs.map((r) => r.objectKey).filter((k) => k !== 'none'))]
    .filter((k) => k.length <= 64)
    .slice(0, MAX_FACT_IDS);

const sourceRefsOf = (field: FactFieldValue): string[] =>
  [...new Set(field.sourceRefs.map((r) => `${r.system}:${r.objectKey}`))]
    .filter((k) => k.length <= 256)
    .slice(0, MAX_SOURCE_REFS);

function factInput(fact: RuntimeFactField, snapshot: DecisionSnapshot | null): TypedDecisionInput {
  const name = `${fact.root}.${fact.name}`;
  const type = fact.type.kind;
  const field = snapshot?.facts[fact.root]?.fields[fact.name];
  if (snapshot === null || field === undefined) {
    return unknownInput(name, type, 'COVERAGE_INSUFFICIENT', null);
  }
  if (field.provenanceClass === 'AI_SUGGESTION') {
    return unknownInput(name, type, 'AI_SUGGESTION_NOT_AUTHORITATIVE', field);
  }
  if (field.verificationStatus === 'DISCOVERED_UNVERIFIED') {
    return unknownInput(name, type, 'DISCOVERY_NOT_VERIFIED', field);
  }
  const nullState = STATE_OF_NULL[field.valueState];
  if (nullState !== undefined) {
    return unknownInput(name, type, nullState === 'stale' ? 'STALE' : null, field, nullState);
  }
  if (field.value === null) return unknownInput(name, type, null, field);
  if (isNegative(field.value) && !coverageOk(snapshot, field)) {
    return unknownInput(name, type, 'COVERAGE_INSUFFICIENT', field);
  }
  return {
    name,
    type,
    value: field.value,
    state: 'known',
    factIds: factIdsOf(field),
    sourceRefs: sourceRefsOf(field),
    provenanceClass: field.provenanceClass,
    verificationStatus: field.verificationStatus,
    queryMethods: [...new Set(field.queryMethods)],
    checkedAt: snapshot.evaluation.checkedAt,
  };
}

/**
 * The decision inputs for one evaluation, sorted by name: every declared fact field
 * (`root.field`), then every declared run input (`inputs.name`). With no snapshot every fact is
 * `unknown (COVERAGE_INSUFFICIENT)`.
 */
export function buildInputs(
  ir: Pick<RuntimeIr, 'facts' | 'inputs'>,
  snapshot: DecisionSnapshot | null,
  runInputs: RunInputValues,
): TypedDecisionInput[] {
  const facts = ir.facts.map((fact) => factInput(fact, snapshot));
  const inputs = ir.inputs.map((decl): TypedDecisionInput => {
    const value = runInputs[decl.name] ?? null;
    const known = value !== null && value.t !== 'null';
    return {
      name: `${INPUTS_ROOT}.${decl.name}`,
      type: decl.type.kind,
      value: known ? (plainOf(value) as TypedDecisionInput['value']) : null,
      state: known ? 'known' : 'unknown',
      factIds: [],
      sourceRefs: [],
      provenanceClass: 'USER_PROVIDED',
      verificationStatus: 'HUMAN_ASSERTED',
      queryMethods: ['HUMAN_PROVIDED'],
    };
  });
  return [...facts, ...inputs].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

function typed(type: ExprType, input: TypedDecisionInput | undefined): RuntimeTypedValue {
  if (input?.state !== 'known') return NULL;
  const value = toTypedValue(type, input.value);
  return 'error' in value ? NULL : value;
}

/**
 * Evaluator bindings (S06 design §4.6): one object per fact root and one for run inputs. A field
 * whose input is not `known`, or whose value does not fit its declared type, is `null`, which the
 * evaluator reads as UNKNOWN in logical positions.
 */
export function bindingsOf(
  ir: Pick<RuntimeIr, 'facts' | 'inputs'>,
  inputs: readonly TypedDecisionInput[],
): ReadonlyMap<string, RuntimeTypedValue> {
  const byName = new Map(inputs.map((input) => [input.name, input]));
  const roots = new Map<string, Record<string, RuntimeTypedValue>>();
  for (const fact of ir.facts) {
    const fields = roots.get(fact.root) ?? {};
    fields[fact.name] = typed(fact.type, byName.get(`${fact.root}.${fact.name}`));
    roots.set(fact.root, fields);
  }
  const runInputs: Record<string, RuntimeTypedValue> = {};
  for (const decl of ir.inputs) {
    runInputs[decl.name] = typed(decl.type, byName.get(`${INPUTS_ROOT}.${decl.name}`));
  }
  const bindings = new Map<string, RuntimeTypedValue>();
  for (const [root, fields] of roots) bindings.set(root, { t: 'object', v: fields });
  bindings.set(INPUTS_ROOT, { t: 'object', v: runInputs });
  return bindings;
}
