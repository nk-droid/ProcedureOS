import { EvidenceContractDefinitionV1Schema } from '@procedureos/contracts';
import type { EvidenceContractDefinitionV1 } from '@procedureos/contracts';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { checkApplicability, extractScopeClaims } from './applicability.js';
import { checkFreshness } from './freshness.js';
import { checkSchema, parseDateTimeUtc, runIntakeChecks } from './intake-checks.js';

const RUNS = Number(process.env['POS_PROPERTY_RUNS'] ?? 1000);
const NOW = Date.parse('2026-12-16T12:00:00.000Z');
const DAY = 86_400_000;

const contract = (patch: Record<string, unknown> = {}): EvidenceContractDefinitionV1 =>
  EvidenceContractDefinitionV1Schema.parse({
    schemaVersion: '1',
    ref: 'evidence:first-article@1.0.0',
    title: 'First article',
    assurance: 'STANDARD',
    acceptedTypes: ['STRUCTURED_VALUE'],
    fields: {
      site: { type: 'string' },
      partRevision: { type: 'string' },
      expiresOn: { type: 'datetime_utc' },
      weight: { type: 'decimal', required: false },
    },
    scopeBinding: {
      dimensions: [
        { dimension: 'site', claimFrom: 'fields.site' },
        { dimension: 'partRevision', claimFrom: 'fields.partRevision' },
      ],
      match: 'EXACT',
    },
    verification: {
      acceptableMethods: ['HUMAN_ATTESTED'],
      reviewerAuthority: {
        roleBinding: 'role-mapping:quality',
        permission: 'evidence.assess',
        independence: 'NOT_SUBMITTER',
      },
    },
    freshness: { expiresAtField: 'expiresOn', minRemainingValiditySeconds: 3600 },
    ...patch,
  });

const good = {
  site: 'PLANT-1',
  partRevision: 'B',
  expiresOn: '2027-01-01T00:00:00Z',
};
const run = { site: 'PLANT-1', partRevision: 'B' };

describe('parseDateTimeUtc', () => {
  it('normalizes offsets to UTC', () => {
    expect(parseDateTimeUtc('2026-12-16T12:00:00+02:00')).toBe(Date.parse('2026-12-16T10:00:00Z'));
    expect(parseDateTimeUtc('2026-12-16T12:00:00-05:30')).toBe(Date.parse('2026-12-16T17:30:00Z'));
  });
  it('rejects non-instants', () => {
    for (const bad of [
      '2026-02-30T00:00:00Z',
      '2026-12-16',
      '2026-12-16T25:00:00Z',
      'x',
      '2026-12-16T12:00:00',
    ]) {
      expect({ bad, parsed: parseDateTimeUtc(bad) }).toEqual({ bad, parsed: null });
    }
  });
  it('is the same instant whatever offset spells it', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 4_102_444_800_000 }),
        fc.integer({ min: -14 * 60, max: 14 * 60 }),
        (ms, offMin) => {
          const local = new Date(ms + offMin * 60_000).toISOString().slice(0, 19);
          const sign = offMin < 0 ? '-' : '+';
          const abs = Math.abs(offMin);
          const zone = `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
          expect(parseDateTimeUtc(`${local}${zone}`)).toBe(Math.floor(ms / 1000) * 1000);
        },
      ),
      { numRuns: RUNS },
    );
  });
});

describe('schema check', () => {
  it('passes a conforming submission and extracts the expiry', () => {
    const out = checkSchema(contract(), good);
    expect(out.result).toBe('PASS');
    expect(out.expiresAtMs).toBe(Date.parse('2027-01-01T00:00:00Z'));
  });
  it('fails a missing required field, a wrong type and an unknown field, by path', () => {
    const out = checkSchema(contract(), { site: 5, expiresOn: good.expiresOn, extra: 1 });
    expect(out.result).toBe('FAIL');
    expect(out.issues).toEqual(
      expect.arrayContaining([
        { path: 'fields.site', code: 'SCHEMA_FIELD_INVALID' },
        { path: 'fields.partRevision', code: 'SCHEMA_FIELD_MISSING' },
        { path: 'fields.extra', code: 'SCHEMA_FIELD_UNKNOWN' },
      ]),
    );
  });
  it('fails when a declared expiry field has no value, even if the field is optional', () => {
    const c = contract({
      fields: {
        site: { type: 'string' },
        partRevision: { type: 'string' },
        expiresOn: { type: 'datetime_utc', required: false },
      },
    });
    const out = checkSchema(c, { site: 'PLANT-1', partRevision: 'B' });
    expect(out.result).toBe('FAIL');
    expect(out.issues).toContainEqual({ path: 'fields.expiresOn', code: 'EXPIRY_MISSING' });
  });
  it('accepts decimals only as strings, never as floats', () => {
    expect(checkSchema(contract(), { ...good, weight: '12.50' }).result).toBe('PASS');
    expect(checkSchema(contract(), { ...good, weight: 12.5 }).result).toBe('FAIL');
  });
  it('checks the issuer allow-list and the document version pattern', () => {
    const c = contract({
      fields: {
        site: { type: 'string' },
        partRevision: { type: 'string' },
        expiresOn: { type: 'datetime_utc' },
        issuer: { type: 'string' },
        docRev: { type: 'string' },
      },
      issuer: {
        issuerField: 'issuer',
        allowedIssuerIds: ['LAB-1'],
        documentVersionField: 'docRev',
        requiredDocumentVersionPattern: '^[A-C]$',
      },
    });
    const base = { ...good, issuer: 'LAB-1', docRev: 'B' };
    expect(checkSchema(c, base).result).toBe('PASS');
    expect(checkSchema(c, { ...base, issuer: 'LAB-9' }).issues).toContainEqual({
      path: 'fields.issuer',
      code: 'ISSUER_NOT_ALLOWED',
    });
    expect(checkSchema(c, { ...base, docRev: 'Z' }).issues).toContainEqual({
      path: 'fields.docRev',
      code: 'DOCUMENT_VERSION_MISMATCH',
    });
  });
});

describe('exact applicability', () => {
  const binding = contract().scopeBinding;
  it('passes only when every bound dimension matches', () => {
    expect(checkApplicability(binding, run, run).result).toBe('PASS');
  });
  it('fails a certificate for another site or revision with SCOPE_DIMENSION_MISMATCH:<dim>', () => {
    expect(checkApplicability(binding, { ...run, site: 'PLANT-2' }, run)).toEqual({
      result: 'FAIL',
      reasonCodes: ['SCOPE_DIMENSION_MISMATCH:site'],
    });
    expect(checkApplicability(binding, { ...run, partRevision: 'C' }, run).reasonCodes).toEqual([
      'SCOPE_DIMENSION_MISMATCH:partRevision',
    ]);
  });
  it('does not pass when the run has not resolved a dimension', () => {
    expect(checkApplicability(binding, run, { site: 'PLANT-1' })).toEqual({
      result: 'NOT_EVALUATED',
      reasonCodes: ['SCOPE_UNRESOLVED'],
    });
  });
  it('does not pass a rule-based binding without an evaluator', () => {
    const rule = { ...binding, match: 'APPLICABILITY_RULE' as const, applicabilityRule: 'x@1' };
    expect(checkApplicability(rule, run, run).result).toBe('NOT_EVALUATED');
  });
  it('passes vacuously with no bound dimensions', () => {
    expect(checkApplicability({ dimensions: [], match: 'EXACT' }, {}, {}).result).toBe('PASS');
  });
  it('is symmetric in evidence and run (identity only)', () => {
    const value = fc.constantFrom('A', 'B', 'C', undefined);
    fc.assert(
      fc.property(value, value, value, value, (s1, p1, s2, p2) => {
        const a = { site: s1, partRevision: p1 };
        const b = { site: s2, partRevision: p2 };
        // Run values must be resolved for a PASS/FAIL verdict; compare only resolved pairs.
        fc.pre(s2 !== undefined && p2 !== undefined && s1 !== undefined && p1 !== undefined);
        expect(checkApplicability(binding, a, b).result).toBe(
          checkApplicability(binding, b, a).result,
        );
      }),
      { numRuns: RUNS },
    );
  });
  it('passes iff the dimension values are equal', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 8 }),
        fc.string({ minLength: 1, maxLength: 8 }),
        (x, y) => {
          const r = checkApplicability(
            binding,
            { site: x, partRevision: 'B' },
            { site: y, partRevision: 'B' },
          );
          expect(r.result).toBe(x === y ? 'PASS' : 'FAIL');
        },
      ),
      { numRuns: RUNS },
    );
  });
  it('reads claims from the declared fields only, strings only', () => {
    expect(extractScopeClaims(binding, { site: 'S', partRevision: 3 })).toEqual({
      site: 'S',
      partRevision: undefined,
    });
  });
});

describe('field paths into json fields', () => {
  const nested = contract({
    fields: {
      cert: { type: 'json' },
      docs: { type: 'json' },
    },
    scopeBinding: {
      dimensions: [{ dimension: 'site', claimFrom: 'fields.cert.siteId' }],
      match: 'EXACT',
    },
    freshness: { expiresAtField: 'docs[].expiryDate' },
  });

  it('claims scope from inside a json field', () => {
    const fields = { cert: { siteId: 'PLANT-1' }, docs: [] };
    expect(extractScopeClaims(nested.scopeBinding, fields)).toEqual({ site: 'PLANT-1' });
  });

  it('takes the earliest expiry across array items, a date as its first instant', () => {
    const fields = {
      cert: { siteId: 'PLANT-1' },
      docs: [{ expiryDate: '2027-06-30' }, { expiryDate: '2027-01-15T08:00:00Z' }],
    };
    expect(checkSchema(nested, fields).expiresAtMs).toBe(Date.parse('2027-01-15T08:00:00Z'));
    const dated = { ...fields, docs: [{ expiryDate: '2027-01-02' }] };
    expect(checkSchema(nested, dated).expiresAtMs).toBe(Date.parse('2027-01-02T00:00:00Z'));
  });

  it('fails closed when an item has no expiry', () => {
    const fields = { cert: {}, docs: [{ expiryDate: '2027-06-30' }, { issued: 'x' }] };
    const outcome = checkSchema(nested, fields);
    expect(outcome.expiresAtMs).toBeNull();
    expect(outcome.issues).toContainEqual({
      path: 'fields.docs[].expiryDate',
      code: 'EXPIRY_MISSING',
    });
  });
});

describe('freshness', () => {
  const f = contract().freshness;
  const inputs = (expiresAtMs: number | null) => ({
    expiresAtMs,
    observedAtMs: null,
    submittedAtMs: NOW,
  });
  it('fails an expired document with EXPIRED', () => {
    expect(checkFreshness(f, inputs(NOW - DAY), NOW)).toMatchObject({
      result: 'FAIL',
      reasonCodes: ['EXPIRED'],
    });
  });
  it('fails a document that expires inside the minimum remaining validity', () => {
    expect(checkFreshness(f, inputs(NOW + 1800_000), NOW)).toMatchObject({
      result: 'FAIL',
      reasonCodes: ['EXPIRING_TOO_SOON'],
    });
  });
  it('is not applicable without a freshness rule', () => {
    expect(checkFreshness(undefined, inputs(null), NOW).result).toBe('NOT_APPLICABLE');
  });
  it('measures maxAge from the observation, else from submission', () => {
    const c = { maxAgeSeconds: 86_400 };
    expect(
      checkFreshness(
        c,
        { expiresAtMs: null, observedAtMs: NOW - 2 * DAY, submittedAtMs: NOW },
        NOW,
      ),
    ).toMatchObject({
      result: 'FAIL',
      reasonCodes: ['STALE_OBSERVATION'],
    });
    expect(
      checkFreshness(c, { expiresAtMs: null, observedAtMs: null, submittedAtMs: NOW }, NOW).result,
    ).toBe('PASS');
  });
  it('is monotonic in time: once stale, always stale', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -30, max: 400 }),
        fc.integer({ min: 0, max: 7200 }),
        fc.integer({ min: 0, max: 400 * 86400 }),
        fc.integer({ min: 0, max: 400 * 86400 }),
        (expiryDays, minRemaining, t1, dt) => {
          const spec = { expiresAtField: 'e', minRemainingValiditySeconds: minRemaining };
          const i = inputs(NOW + expiryDays * DAY);
          const early = NOW + t1 * 1000;
          const late = early + dt * 1000;
          const staleEarly = checkFreshness(spec, i, early).result === 'FAIL';
          const staleLate = checkFreshness(spec, i, late).result === 'FAIL';
          expect(!staleEarly || staleLate).toBe(true);
        },
      ),
      { numRuns: RUNS },
    );
  });
});

describe('runIntakeChecks', () => {
  const at = (fields: Record<string, unknown>, runDimensions = run, c = contract()) =>
    runIntakeChecks(c, { fields, nowMs: NOW, runDimensions });

  it('reports the four checks separately and leaves acceptance pending', () => {
    const out = at(good);
    expect(out.checks).toEqual({
      schema: 'PASS',
      applicability: 'PASS',
      freshness: 'PASS',
      integrity: 'NOT_APPLICABLE',
    });
    expect(out.acceptance).toBe('PENDING');
    expect(out.reasonCodes).toEqual([]);
  });
  it('rejects expired evidence at intake (stored, REJECTED)', () => {
    const out = at({ ...good, expiresOn: '2026-01-01T00:00:00Z' });
    expect(out.checks.freshness).toBe('FAIL');
    expect(out.acceptance).toBe('REJECTED');
    expect(out.reasonCodes).toContain('EXPIRED');
  });
  it('fails applicability for another site', () => {
    const out = at({ ...good, site: 'PLANT-2' });
    expect(out.checks.applicability).toBe('FAIL');
    expect(out.reasonCodes).toContain('SCOPE_DIMENSION_MISMATCH:site');
  });
  it('never yields ACCEPTED (property)', () => {
    fc.assert(
      fc.property(
        fc.record({
          site: fc.constantFrom('PLANT-1', 'PLANT-2'),
          partRevision: fc.constantFrom('A', 'B'),
          expiresOn: fc.constantFrom('2020-01-01T00:00:00Z', '2030-01-01T00:00:00Z', 'garbage'),
        }),
        (fields) => {
          const out = at(fields);
          expect(['PENDING', 'REJECTED']).toContain(out.acceptance);
        },
      ),
      { numRuns: RUNS },
    );
  });
  it('is deterministic in its inputs', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('PLANT-1', 'PLANT-2'),
        fc.integer({ min: -3, max: 3 }),
        (site, days) => {
          const fields = { ...good, site, expiresOn: new Date(NOW + days * DAY).toISOString() };
          expect(at(fields)).toEqual(at(fields));
        },
      ),
      { numRuns: RUNS },
    );
  });
});
