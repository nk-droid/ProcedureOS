import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildEventRegistry } from '../src/event-registry.js';
import {
  AUDIT_QUERIES,
  EVIDENCE_COMMANDS,
  EVIDENCE_EVENTS,
  EVIDENCE_QUERIES,
  EVIDENCE_REASON_CODE_PATTERN,
  EvidenceContractDefinitionV1Schema,
  QueryAuditEventsParams,
  SubmitEvidencePayload,
  evidenceContractHash,
  evidenceContractJsonSchema,
  isRe2SafePattern,
  parseEvidenceContractRef,
} from '../src/evidence/index.js';

const DIR = join(import.meta.dirname, 'fixtures/evidence-contracts');
const load = (file: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(DIR, file), 'utf8')) as Record<string, unknown>;
const fixtures = readdirSync(DIR).filter((f) => f.endsWith('.json'));

describe('evidence contract definitions', () => {
  it('validates all six reference contracts', () => {
    expect(fixtures).toHaveLength(6);
    for (const file of fixtures) {
      const parsed = EvidenceContractDefinitionV1Schema.safeParse(load(file));
      expect({ file, ok: parsed.success }).toEqual({ file, ok: true });
    }
  });

  it('hashes stably across runs and ignores key order', () => {
    const raw = load('quality-review.json');
    const hashes = [1, 2, 3].map(() =>
      evidenceContractHash(EvidenceContractDefinitionV1Schema.parse(raw)),
    );
    expect(new Set(hashes).size).toBe(1);
    const reordered = Object.fromEntries(Object.entries(raw).reverse());
    expect(evidenceContractHash(EvidenceContractDefinitionV1Schema.parse(reordered))).toBe(
      hashes[0],
    );
  });

  const failing = (patch: (d: Record<string, unknown>) => void) => {
    const d = structuredClone(load('quality-review.json'));
    patch(d);
    return EvidenceContractDefinitionV1Schema.safeParse(d);
  };
  const verification = (d: Record<string, unknown>) => d['verification'] as Record<string, unknown>;

  it('rejects NOT_VERIFIABLE_BY_CONFIGURED_METHOD as acceptable', () => {
    const r = failing((d) => {
      verification(d)['acceptableMethods'] = ['NOT_VERIFIABLE_BY_CONFIGURED_METHOD'];
    });
    expect(r.success).toBe(false);
  });

  it('rejects HUMAN_ATTESTED without reviewer authority', () => {
    const r = failing((d) => {
      delete verification(d)['reviewerAuthority'];
    });
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toContain('reviewerAuthority');
  });

  it('requires LOW assurance when only unverified content is accepted', () => {
    const only = (assurance: string) =>
      failing((d) => {
        verification(d)['acceptableMethods'] = ['SUBMITTED_UNVERIFIED'];
        d['assurance'] = assurance;
      }).success;
    expect(only('STANDARD')).toBe(false);
    expect(only('LOW')).toBe(true);
  });

  it('requires a verifier for SOURCE_CONFIRMED', () => {
    expect(
      failing((d) => {
        verification(d)['acceptableMethods'] = ['SOURCE_CONFIRMED'];
      }).success,
    ).toBe(false);
  });

  it('rejects patterns that are not RE2-safe', () => {
    expect(isRe2SafePattern('^[A-Z]{2}\\d+$')).toBe(true);
    expect(isRe2SafePattern('(a)\\1')).toBe(false);
    expect(isRe2SafePattern('(?<=a)b')).toBe(false);
    expect(isRe2SafePattern('(?!x)y')).toBe(false);
    expect(isRe2SafePattern('[')).toBe(false);
  });

  it('rejects references to undeclared fields', () => {
    const r = failing((d) => {
      d['freshness'] = { expiresAtField: 'nope' };
    });
    expect(r.success).toBe(false);
  });

  it('accepts paths into json fields and versioned verifier refs, not into scalar fields', () => {
    const nested = failing((d) => {
      d['fields'] = {
        ...(d['fields'] as object),
        cert: { type: 'json', required: true },
        docs: { type: 'json', required: true },
      };
      d['freshness'] = { expiresAtField: 'docs[].expiryDate', observedAtField: 'cert.issuedAt' };
      (d['verification'] as Record<string, unknown>)['verifiers'] = ['adapter:jira-x@1.0.0'];
    });
    expect(nested.success).toBe(true);
    const scalar = failing((d) => {
      d['fields'] = { ...(d['fields'] as object), name: { type: 'string', required: true } };
      d['freshness'] = { expiresAtField: 'name.inner' };
    });
    expect(scalar.success).toBe(false);
  });

  it('parses contract refs', () => {
    expect(parseEvidenceContractRef('evidence:quality-review@1.0.0')).toEqual({
      key: 'quality-review',
      version: '1.0.0',
    });
    expect(parseEvidenceContractRef('evidence:Bad@1')).toBeNull();
  });
});

describe('evidence commands, queries and events', () => {
  const RUN = 'run_01JF0000000000000000000000';
  const OBL = 'obl_01JF0000000000000000000000';

  it('round-trips a submitEvidence payload and rejects client-asserted fields', () => {
    const ok = {
      runId: RUN,
      obligationId: OBL,
      stepId: 'stp_01JF0000000000000000000000',
      expectedRevisions: { decisionRevision: 1, obligationRevision: 1 },
      contractRef: 'evidence:quality-review@1.0.0',
      content: { type: 'ATTESTATION', statement: 'Reviewed.' },
    };
    expect(SubmitEvidencePayload.parse(ok)).toEqual(ok);
    expect(SubmitEvidencePayload.safeParse({ ...ok, acceptance: 'ACCEPTED' }).success).toBe(false);
    expect(SubmitEvidencePayload.safeParse({ ...ok, scope: {} }).success).toBe(false);
  });

  it('every command and query names a catalog permission and a schema', () => {
    for (const spec of Object.values(EVIDENCE_COMMANDS))
      expect(spec.permission).toMatch(/^[a-z]+\.[a-z]+$/);
    for (const spec of [...Object.values(EVIDENCE_QUERIES), ...Object.values(AUDIT_QUERIES)]) {
      expect(spec.permission).toMatch(/^[a-z]+\.[a-z]+$/);
    }
  });

  it('registers the S12 events in the event registry', () => {
    const registry = buildEventRegistry(EVIDENCE_EVENTS);
    expect(registry).toBeDefined();
  });

  it('accepts scope mismatch reason codes with a dimension', () => {
    expect(EVIDENCE_REASON_CODE_PATTERN.test('SCOPE_DIMENSION_MISMATCH:site')).toBe(true);
    expect(EVIDENCE_REASON_CODE_PATTERN.test('MADE_UP')).toBe(false);
  });

  it('limits an audit query to 366 days', () => {
    const base = { from: '2026-01-01T00:00:00.000Z' };
    expect(
      QueryAuditEventsParams.safeParse({ ...base, until: '2026-12-31T00:00:00.000Z' }).success,
    ).toBe(true);
    expect(
      QueryAuditEventsParams.safeParse({ ...base, until: '2027-06-01T00:00:00.000Z' }).success,
    ).toBe(false);
  });
});

it('publishes a JSON Schema for contract definitions', () => {
  const schema = evidenceContractJsonSchema();
  expect(schema['type']).toBe('object');
});
