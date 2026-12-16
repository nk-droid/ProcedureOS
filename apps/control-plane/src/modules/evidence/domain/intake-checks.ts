import { DECIMAL_STRING_PATTERN } from '@procedureos/contracts';
import type {
  EvidenceAcceptance,
  EvidenceCheckResult,
  EvidenceContractDefinitionV1,
  EvidenceFieldSpec,
} from '@procedureos/contracts';
import { checkApplicability, extractScopeClaims } from './applicability.js';
import { valuesAt } from './field-paths.js';
import { checkFreshness } from './freshness.js';

/**
 * The pure intake checks of S12 design §5.3 (T12-010): schema, issuer and document version,
 * freshness, exact scope applicability and integrity, each reported separately (EVD-003). No clock
 * is read: `nowMs` and `submittedAtMs` come in. Dates with an offset are normalized to UTC before
 * any comparison; decimals are strings and never become floats (D-23).
 */

export type SchemaIssueCode =
  | 'SCHEMA_FIELD_MISSING'
  | 'SCHEMA_FIELD_INVALID'
  | 'SCHEMA_FIELD_UNKNOWN'
  | 'EXPIRY_MISSING'
  | 'ISSUER_NOT_ALLOWED'
  | 'DOCUMENT_VERSION_MISMATCH';

export type SchemaIssue = { readonly path: string; readonly code: SchemaIssueCode };

const DATETIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;
const DURATION_PATTERN =
  /^P(?!$)(?:\d+Y)?(?:\d+M)?(?:\d+W)?(?:\d+D)?(?:T(?=\d)(?:\d+H)?(?:\d+M)?(?:\d+(?:\.\d+)?S)?)?$/;

/** UTC milliseconds of an RFC 3339 date-time with `Z` or an offset; `null` if it is not a real instant. */
export function parseDateTimeUtc(value: string): number | null {
  const m = DATETIME_PATTERN.exec(value);
  if (m === null) return null;
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return null;
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return null;
  const millis = Number((m[7] ?? '').padEnd(3, '0').slice(0, 3) || '0');
  let offsetMs = 0;
  const zone = m[8] ?? 'Z';
  if (zone !== 'Z') {
    const [oh, om] = zone.slice(1).split(':').map(Number) as [number, number];
    if (oh > 23 || om > 59) return null;
    offsetMs = (zone.startsWith('-') ? -1 : 1) * (oh * 60 + om) * 60_000;
  }
  return Date.UTC(year, month - 1, day, hour, minute, second, millis) - offsetMs;
}

function matchesType(spec: EvidenceFieldSpec, value: unknown): boolean {
  switch (spec.type) {
    case 'string':
      return (
        typeof value === 'string' &&
        (spec.maxLength === undefined || Array.from(value).length <= spec.maxLength) &&
        (spec.pattern === undefined || new RegExp(spec.pattern, 'u').test(value))
      );
    case 'boolean':
      return typeof value === 'boolean';
    case 'integer':
      return typeof value === 'number' && Number.isSafeInteger(value);
    case 'decimal':
      return typeof value === 'string' && DECIMAL_STRING_PATTERN.test(value);
    case 'datetime_utc':
      return typeof value === 'string' && parseDateTimeUtc(value) !== null;
    case 'duration':
      return typeof value === 'string' && DURATION_PATTERN.test(value);
    case 'enum':
      return typeof value === 'string' && (spec.values ?? []).includes(value);
    case 'json':
      return true;
  }
}

export type SchemaOutcome = {
  readonly result: Extract<EvidenceCheckResult, 'PASS' | 'FAIL'>;
  readonly issues: readonly SchemaIssue[];
  readonly expiresAtMs: number | null;
  readonly observedAtMs: number | null;
  readonly issuerId: string | null;
  readonly documentVersion: string | null;
};

const stringField = (fields: Readonly<Record<string, unknown>>, name: string | undefined) => {
  const value = name === undefined ? undefined : fields[name];
  return typeof value === 'string' ? value : null;
};
const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A date-time, or a date read as its first instant (00:00Z), so an expiry date never extends. */
function instantOf(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  return DATE_ONLY_PATTERN.test(value)
    ? parseDateTimeUtc(`${value}T00:00:00Z`)
    : parseDateTimeUtc(value);
}

/** The earliest instant at a freshness path; `null` when any value there is not an instant. */
const instantField = (fields: Readonly<Record<string, unknown>>, path: string | undefined) => {
  if (path === undefined) return null;
  const instants = valuesAt(fields, path).map(instantOf);
  if (instants.length === 0 || instants.some((ms) => ms === null)) return null;
  return Math.min(...(instants as number[]));
};

/** Schema, issuer, document version and the presence of declared expiry/observation fields. */
export function checkSchema(
  contract: EvidenceContractDefinitionV1,
  fields: Readonly<Record<string, unknown>>,
): SchemaOutcome {
  const issues: SchemaIssue[] = [];
  for (const [name, spec] of Object.entries(contract.fields)) {
    const path = `fields.${name}`;
    const value = fields[name];
    if (value === undefined) {
      if (spec.required) issues.push({ path, code: 'SCHEMA_FIELD_MISSING' });
    } else if (value === null) {
      if (!spec.nullable)
        issues.push({
          path,
          code: spec.required ? 'SCHEMA_FIELD_MISSING' : 'SCHEMA_FIELD_INVALID',
        });
    } else if (!matchesType(spec, value)) {
      issues.push({ path, code: 'SCHEMA_FIELD_INVALID' });
    }
  }
  for (const name of Object.keys(fields)) {
    if (!Object.hasOwn(contract.fields, name)) {
      issues.push({ path: `fields.${name}`, code: 'SCHEMA_FIELD_UNKNOWN' });
    }
  }
  const { freshness, issuer } = contract;
  const expiresAtMs = instantField(fields, freshness?.expiresAtField);
  const observedAtMs = instantField(fields, freshness?.observedAtField);
  // A contract that declares an expiry field needs a value in it, even if the field is optional.
  if (freshness?.expiresAtField !== undefined && expiresAtMs === null) {
    issues.push({ path: `fields.${freshness.expiresAtField}`, code: 'EXPIRY_MISSING' });
  }
  const issuerId = stringField(fields, issuer?.issuerField);
  if (
    issuer?.allowedIssuerIds !== undefined &&
    (issuerId === null || !issuer.allowedIssuerIds.includes(issuerId))
  ) {
    issues.push({ path: `fields.${issuer.issuerField}`, code: 'ISSUER_NOT_ALLOWED' });
  }
  const documentVersion = stringField(fields, issuer?.documentVersionField);
  if (issuer?.requiredDocumentVersionPattern !== undefined) {
    const pattern = new RegExp(issuer.requiredDocumentVersionPattern, 'u');
    if (documentVersion === null || !pattern.test(documentVersion)) {
      issues.push({
        path: `fields.${issuer.documentVersionField ?? issuer.issuerField}`,
        code: 'DOCUMENT_VERSION_MISMATCH',
      });
    }
  }
  return {
    result: issues.length === 0 ? 'PASS' : 'FAIL',
    issues,
    expiresAtMs,
    observedAtMs,
    issuerId,
    documentVersion,
  };
}

export type IntakeInput = {
  readonly fields: Readonly<Record<string, unknown>>;
  /** UTC milliseconds the submission arrives (the command's single `now`). */
  readonly nowMs: number;
  /** The run's value for each scope dimension it knows. */
  readonly runDimensions: Readonly<Record<string, string | undefined>>;
  /** `true` when the content carries an object whose hash is recorded (uploads; none in R1). */
  readonly hasHashedObject?: boolean;
};

export type IntakeOutcome = {
  readonly checks: {
    readonly schema: EvidenceCheckResult;
    readonly applicability: EvidenceCheckResult;
    readonly freshness: EvidenceCheckResult;
    readonly integrity: EvidenceCheckResult;
  };
  /** What the intake assessment records: `REJECTED` when freshness failed, else `PENDING`. */
  readonly acceptance: Extract<EvidenceAcceptance, 'PENDING' | 'REJECTED'>;
  readonly reasonCodes: readonly string[];
  readonly schemaIssues: readonly SchemaIssue[];
  readonly declaredScope: Readonly<Record<string, string | undefined>>;
  readonly expiresAtMs: number | null;
  readonly observedAtMs: number | null;
  readonly issuerId: string | null;
  readonly documentVersion: string | null;
  readonly freshnessValidUntilMs: number | null;
};

/**
 * Runs every check once. `schema: FAIL` and `applicability: FAIL` are the caller's to reject
 * (`EVIDENCE_INVALID`, `EVIDENCE_NOT_APPLICABLE`): nothing is stored. A stale version is stored and
 * `REJECTED` (design §5.2). Intake never produces `ACCEPTED`: acceptance needs a method.
 */
export function runIntakeChecks(
  contract: EvidenceContractDefinitionV1,
  input: IntakeInput,
): IntakeOutcome {
  const schema = checkSchema(contract, input.fields);
  const declaredScope = extractScopeClaims(contract.scopeBinding, input.fields);
  const applicability = checkApplicability(
    contract.scopeBinding,
    declaredScope,
    input.runDimensions,
  );
  const freshness = checkFreshness(
    contract.freshness,
    {
      expiresAtMs: schema.expiresAtMs,
      observedAtMs: schema.observedAtMs,
      submittedAtMs: input.nowMs,
    },
    input.nowMs,
  );
  const integrity: EvidenceCheckResult = input.hasHashedObject === true ? 'PASS' : 'NOT_APPLICABLE';
  const reasonCodes = [
    ...schema.issues.map((i) => i.code),
    ...applicability.reasonCodes,
    ...freshness.reasonCodes,
  ];
  return {
    checks: {
      schema: schema.result,
      applicability: applicability.result,
      freshness: freshness.result,
      integrity,
    },
    acceptance: freshness.result === 'FAIL' ? 'REJECTED' : 'PENDING',
    reasonCodes: [...new Set(reasonCodes)],
    schemaIssues: schema.issues,
    declaredScope,
    expiresAtMs: schema.expiresAtMs,
    observedAtMs: schema.observedAtMs,
    issuerId: schema.issuerId,
    documentVersion: schema.documentVersion,
    freshnessValidUntilMs: freshness.validUntilMs,
  };
}
