import type {
  EvidenceContractDefinition,
  EvidenceFieldSpec,
} from '../../../src/package-loader/evidence-contract.js';

/**
 * A test-only reading of an evidence contract (S12 owns the real validator, IF-32). It assesses
 * one submission against a contract and a run context, so the fixtures can show the outcomes the
 * demo relies on: accepted, not applicable (wrong scope), expired, invalid and not accepted.
 */

export type Outcome =
  | 'SATISFIED'
  | 'EVIDENCE_INVALID'
  | 'EVIDENCE_NOT_APPLICABLE'
  | 'EVIDENCE_EXPIRED'
  | 'EVIDENCE_NOT_ACCEPTED';

export type Submission = {
  method: string;
  acceptance: string;
  integrity: 'PASS' | 'FAIL';
  fields: Record<string, unknown>;
};

export type RunContext = {
  scope: Record<string, string>;
  evaluationTime: string;
  effectiveFrom?: string;
  qualityContext?: { sourceFindingIds: string[] };
  roleMembers?: Record<string, string[]>;
  acceptedEvidenceIds?: string[];
  reviewer?: string;
};

export type Assessment = { outcome: Outcome; integrity: 'PASS' | 'FAIL'; reasons: string[] };

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const DAY_MS = 86_400_000;

function fieldProblems(spec: EvidenceFieldSpec, value: unknown, at: string): string[] {
  if (value === undefined || value === null) return spec.required === true ? [`${at} missing`] : [];
  const out: string[] = [];
  const bad = (why: string) => out.push(`${at} ${why}`);
  if (spec.const !== undefined && value !== spec.const) bad(`must be ${String(spec.const)}`);
  switch (spec.type) {
    case 'integer':
    case 'decimal':
      if (typeof value !== 'number' || (spec.type === 'integer' && !Number.isInteger(value))) {
        bad(`is not ${spec.type}`);
      } else {
        if (spec.min !== undefined && value < spec.min) bad(`is below ${String(spec.min)}`);
        if (spec.max !== undefined && value > spec.max) bad(`is above ${String(spec.max)}`);
      }
      break;
    case 'boolean':
      if (typeof value !== 'boolean') bad('is not boolean');
      break;
    case 'date':
    case 'datetime':
      if (typeof value !== 'string' || !(spec.type === 'date' ? DATE : DATETIME).test(value)) {
        bad(`is not a ${spec.type}`);
      }
      break;
    case 'enum':
      if (typeof value !== 'string' || !(spec.values ?? []).includes(value)) bad('is not allowed');
      break;
    case 'array':
      if (!Array.isArray(value)) {
        bad('is not a list');
        break;
      }
      if (spec.minItems !== undefined && value.length < spec.minItems) bad('has too few items');
      if (spec.maxItems !== undefined && value.length > spec.maxItems) bad('has too many items');
      if (spec.items !== undefined) {
        const items = spec.items;
        value.forEach((item, i) => out.push(...fieldProblems(items, item, `${at}[${String(i)}]`)));
      }
      break;
    case 'object':
      if (typeof value !== 'object' || Array.isArray(value)) bad('is not an object');
      else out.push(...objectProblems(spec.fields ?? {}, value as Record<string, unknown>, at));
      break;
    case 'string':
    case 'text':
    case 'document_ref':
    case 'evidence_ref':
    case 'account_ref':
    case 'issue_ref':
      if (typeof value !== 'string') bad('is not text');
      else {
        if (spec.minLength !== undefined && value.length < spec.minLength) bad('is too short');
        if (spec.maxLength !== undefined && value.length > spec.maxLength) bad('is too long');
        if (spec.pattern !== undefined && !new RegExp(spec.pattern).test(value)) bad('mismatch');
      }
  }
  return out;
}

function objectProblems(
  fields: Record<string, EvidenceFieldSpec>,
  value: Record<string, unknown>,
  at: string,
): string[] {
  return Object.entries(fields).flatMap(([key, spec]) =>
    fieldProblems(spec, value[key], at === '' ? key : `${at}.${key}`),
  );
}

/** Values at `fields.a.b` or `fields.list[].x` (always a list). */
export function valuesAt(fields: Record<string, unknown>, path: string): unknown[] {
  let current: unknown[] = [fields];
  for (const segment of path.split('.').slice(1)) {
    const key = segment.replace('[]', '');
    current = current.flatMap((v) => {
      const next = typeof v === 'object' && v !== null ? (v as Record<string, unknown>)[key] : null;
      return segment.endsWith('[]') && Array.isArray(next) ? (next as unknown[]) : [next];
    });
  }
  return current.flatMap((v) => (Array.isArray(v) ? (v as unknown[]) : [v]));
}

function contextValue(ctx: RunContext, ref: string): unknown {
  if (ref === 'evaluationTime') return ctx.evaluationTime;
  if (ref === 'effectiveFrom') return ctx.effectiveFrom;
  if (ref === 'reviewer') return ctx.reviewer;
  if (ref === 'qualityContext.sourceFindingIds') return ctx.qualityContext?.sourceFindingIds;
  if (ref.startsWith('scope.')) return ctx.scope[ref.slice('scope.'.length)];
  return undefined;
}

const time = (v: unknown): number => (typeof v === 'string' ? Date.parse(v) : Number.NaN);

export function assess(
  contract: EvidenceContractDefinition,
  submission: Submission,
  ctx: RunContext,
): Assessment {
  const result = (outcome: Outcome, reasons: string[] = []): Assessment => ({
    outcome,
    integrity: submission.integrity,
    reasons,
  });
  const fields = submission.fields;
  const invalid = objectProblems(contract.fields, fields, '');
  if (invalid.length > 0) return result('EVIDENCE_INVALID', invalid);

  const mismatched = contract.scopeBinding.dimensions
    .filter((d) => valuesAt(fields, d.claimFrom).some((v) => v !== ctx.scope[d.dimension]))
    .map((d) => d.dimension);
  if (mismatched.length > 0) return result('EVIDENCE_NOT_APPLICABLE', mismatched);

  const now = time(ctx.evaluationTime);
  const freshness = contract.freshness;
  if (freshness?.expiresAtField !== undefined) {
    const expired = valuesAt(fields, freshness.expiresAtField).some(
      (v) => v !== null && time(v) <= now,
    );
    if (expired) return result('EVIDENCE_EXPIRED', [freshness.expiresAtField]);
  }
  if (freshness?.observedAtField !== undefined && freshness.maxAgeSeconds !== undefined) {
    const maxAge = freshness.maxAgeSeconds * 1000;
    if (valuesAt(fields, freshness.observedAtField).some((v) => now - time(v) > maxAge)) {
      return result('EVIDENCE_EXPIRED', [freshness.observedAtField]);
    }
  }

  const broken: string[] = [];
  for (const c of contract.constraints ?? []) {
    const values = valuesAt(fields, c.field);
    const ref = c.ref === undefined ? undefined : contextValue(ctx, c.ref);
    let ok = true;
    if (c.kind === 'SUPERSET_OF') {
      ok = Array.isArray(ref) && ref.every((r) => values.includes(r));
    } else if (c.kind === 'EACH_EQUALS') {
      ok = values.every((v) => v === ref);
    } else if (c.kind === 'NOT_AFTER') {
      const days = c.plusDaysField === undefined ? 0 : Number(valuesAt(fields, c.plusDaysField)[0]);
      ok = values.every((v) => time(v) <= time(ref) + days * DAY_MS);
    } else if (c.kind === 'REQUIRES_ITEMS_WITH') {
      ok = (c.values ?? []).every((v) => values.includes(v));
    } else if (c.kind === 'MEMBER_OF_ROLE') {
      const members = ctx.roleMembers?.[c.ref ?? ''] ?? [];
      ok = values.every((v) => typeof v === 'string' && members.includes(v));
    } else if (c.kind === 'DIFFERENT_FROM') {
      ok = values.every((v) => v !== ref);
    } else {
      ok = values.every(
        (v) => typeof v === 'string' && (ctx.acceptedEvidenceIds ?? []).includes(v),
      );
    }
    if (!ok) broken.push(c.id);
  }
  if (broken.length > 0) return result('EVIDENCE_INVALID', broken);

  const accepted =
    submission.acceptance === 'ACCEPTED' &&
    contract.verification.acceptableMethods.includes(
      submission.method as (typeof contract.verification.acceptableMethods)[number],
    );
  return accepted ? result('SATISFIED') : result('EVIDENCE_NOT_ACCEPTED', [submission.method]);
}
