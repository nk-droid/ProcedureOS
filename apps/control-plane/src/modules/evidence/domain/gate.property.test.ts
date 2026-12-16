import { EvidenceContractDefinitionV1Schema } from '@procedureos/contracts';
import type {
  EvidenceAcceptance,
  EvidenceContractDefinitionV1,
  EvidenceVerificationMethod,
} from '@procedureos/contracts';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { NO_SCOPE_HASH, evaluateGate } from './gate.js';
import type { GateAssessment, GateHead, GateObligation } from './gate.js';

const RUNS = Number(process.env['POS_PROPERTY_RUNS'] ?? 1000);
const REF = 'evidence:quality-review@1.0.0';
const SCOPE = `sha256:${'a'.repeat(64)}`;
const OTHER_SCOPE = `sha256:${'b'.repeat(64)}`;
const T0 = Date.parse('2026-12-16T12:00:00Z');

const contract = (
  methods: EvidenceVerificationMethod[] = ['HUMAN_ATTESTED'],
  patch: Record<string, unknown> = {},
): EvidenceContractDefinitionV1 =>
  EvidenceContractDefinitionV1Schema.parse({
    schemaVersion: '1',
    ref: REF,
    title: 'Quality review',
    assurance: methods.every((m) => m === 'SUBMITTED_UNVERIFIED') ? 'LOW' : 'STANDARD',
    acceptedTypes: ['ATTESTATION'],
    fields: {},
    scopeBinding: { dimensions: [], match: 'EXACT' },
    verification: {
      acceptableMethods: methods,
      ...(methods.includes('HUMAN_ATTESTED')
        ? {
            reviewerAuthority: {
              roleBinding: 'role-mapping:quality',
              permission: 'evidence.assess',
              independence: 'NOT_SUBMITTER',
            },
          }
        : {}),
    },
    ...patch,
  });

const obligation = (patch: Partial<GateObligation> = {}): GateObligation => ({
  evidenceContractRef: REF,
  scopeHash: SCOPE,
  status: 'ACTIVE',
  ...patch,
});

let seq = 0;
const assessment = (patch: Partial<GateAssessment> = {}): GateAssessment => ({
  id: `eva_${String(seq++)}`,
  acceptance: 'ACCEPTED',
  verificationMethod: 'HUMAN_ATTESTED',
  scopeHash: SCOPE,
  freshnessValidUntilMs: null,
  decisionId: 'dec_1',
  obligationRevision: 1,
  assessedAtMs: T0,
  assessorAccountId: 'reviewer-1',
  ...patch,
});
const head = (
  lineage: string,
  a: GateAssessment | null,
  kind: GateHead['record']['recordKind'] = 'SUBMISSION',
  contractRef = REF,
): GateHead => ({
  record: {
    id: `evd_${lineage}`,
    lineageId: `evd_${lineage}`,
    versionNo: 1,
    recordKind: kind,
    contractRef,
  },
  assessment: a,
});

const arbMethod = fc.constantFrom<EvidenceVerificationMethod>(
  'SUBMITTED_UNVERIFIED',
  'HUMAN_ATTESTED',
  'SOURCE_CONFIRMED',
  'NOT_VERIFIABLE_BY_CONFIGURED_METHOD',
);
const arbAcceptance = fc.constantFrom<EvidenceAcceptance>(
  'PENDING',
  'ACCEPTED',
  'REJECTED',
  'INVALIDATED',
);
const arbAssessment = fc.record({
  acceptance: arbAcceptance,
  verificationMethod: arbMethod,
  scopeHash: fc.constantFrom(SCOPE, OTHER_SCOPE),
  freshnessValidUntilMs: fc.option(fc.integer({ min: T0 - 86_400_000, max: T0 + 86_400_000 }), {
    nil: null,
  }),
  assessorAccountId: fc.constantFrom('reviewer-1', 'reviewer-2', null),
});
const arbHead = fc.record({
  lineage: fc.string({ minLength: 1, maxLength: 4, unit: fc.constantFrom('a', 'b', 'c', 'd') }),
  a: fc.option(arbAssessment, { nil: null }),
  kind: fc.constantFrom<GateHead['record']['recordKind']>(
    'SUBMISSION',
    'REPLACEMENT',
    'WITHDRAWAL',
  ),
  contractRef: fc.constantFrom(REF, 'evidence:other@1.0.0'),
});
type ArbHead = {
  lineage: string;
  a: Omit<GateAssessment, 'id' | 'decisionId' | 'obligationRevision' | 'assessedAtMs'> | null;
  kind: GateHead['record']['recordKind'];
  contractRef: string;
};
const toHead = (h: ArbHead): GateHead =>
  head(h.lineage, h.a === null ? null : assessment(h.a), h.kind, h.contractRef);
// One head per lineage, as the repository returns them.
const arbHeads = fc.array(arbHead, { maxLength: 8 }).map((hs) => {
  const seen = new Set<string>();
  return hs.filter((h) => !seen.has(h.lineage) && seen.add(h.lineage)).map(toHead);
});
const arbContractSimple = fc
  .subarray<EvidenceVerificationMethod>(['SUBMITTED_UNVERIFIED', 'HUMAN_ATTESTED'], {
    minLength: 1,
  })
  .chain((methods) =>
    fc.integer({ min: 1, max: 3 }).map((minAccepted) => contract(methods, { minAccepted })),
  );

describe('evaluateGate: cases', () => {
  it('is not required without a contract binding', () => {
    const v = evaluateGate([], null, obligation({ evidenceContractRef: undefined }), T0);
    expect(v).toMatchObject({
      satisfied: true,
      notRequired: true,
      reasonCodes: ['NOT_EVIDENCE_BOUND'],
    });
  });
  it('fails closed when the contract is not registered', () => {
    const v = evaluateGate([head('a', assessment())], null, obligation(), T0);
    expect(v).toMatchObject({
      satisfied: false,
      blockReason: 'EVIDENCE_MISSING',
      reasonCodes: ['CONTRACT_NOT_REGISTERED'],
    });
  });
  it('reports missing evidence', () => {
    expect(evaluateGate([], contract(), obligation(), T0)).toMatchObject({
      satisfied: false,
      blockReason: 'EVIDENCE_MISSING',
      reasonCodes: ['NO_EVIDENCE'],
    });
  });
  it('reports submitted but not yet assessed evidence as not accepted', () => {
    expect(evaluateGate([head('a', null)], contract(), obligation(), T0)).toMatchObject({
      satisfied: false,
      blockReason: 'EVIDENCE_NOT_ACCEPTED',
      reasonCodes: ['ACCEPTANCE_PENDING'],
    });
  });
  it('is satisfied by accepted, attested, in-scope, fresh evidence', () => {
    const v = evaluateGate(
      [head('a', assessment({ freshnessValidUntilMs: T0 + 1000 }))],
      contract(),
      obligation(),
      T0,
    );
    expect(v.satisfied).toBe(true);
    expect(v.earliestExpiryMs).toBe(T0 + 1000);
    expect(v.accepted).toHaveLength(1);
  });
  it('hash-only or unverified evidence cannot satisfy a contract that excludes the method (S12-AC-012)', () => {
    const h = head('a', assessment({ verificationMethod: 'SUBMITTED_UNVERIFIED' }));
    expect(evaluateGate([h], contract(['HUMAN_ATTESTED']), obligation(), T0)).toMatchObject({
      satisfied: false,
      reasonCodes: ['METHOD_NOT_ACCEPTABLE'],
    });
  });
  it('a withdrawn latest version leaves nothing, even if an earlier version was accepted', () => {
    const withdrawn = head('a', assessment(), 'WITHDRAWAL');
    expect(evaluateGate([withdrawn], contract(), obligation(), T0)).toMatchObject({
      satisfied: false,
      blockReason: 'EVIDENCE_MISSING',
    });
  });
  it('rejects scope drift, contract drift and expiry with their own reasons', () => {
    const c = contract();
    expect(
      evaluateGate([head('a', assessment({ scopeHash: OTHER_SCOPE }))], c, obligation(), T0)
        .reasonCodes,
    ).toEqual(['SCOPE_CHANGED']);
    expect(
      evaluateGate(
        [head('a', assessment(), 'SUBMISSION', 'evidence:other@1.0.0')],
        c,
        obligation(),
        T0,
      ).reasonCodes,
    ).toEqual(['CONTRACT_MISMATCH']);
    expect(
      evaluateGate([head('a', assessment({ freshnessValidUntilMs: T0 }))], c, obligation(), T0)
        .reasonCodes,
    ).toEqual(['EXPIRED']);
    expect(
      evaluateGate([head('a', assessment({ acceptance: 'INVALIDATED' }))], c, obligation(), T0)
        .reasonCodes,
    ).toEqual(['ACCEPTANCE_INVALIDATED']);
  });
  it('needs minAccepted distinct lineages', () => {
    const c = contract(['HUMAN_ATTESTED'], { minAccepted: 2 });
    const one = evaluateGate([head('a', assessment())], c, obligation(), T0);
    expect(one).toMatchObject({ satisfied: false, reasonCodes: ['INSUFFICIENT_ACCEPTED'] });
    const two = evaluateGate(
      [head('a', assessment()), head('b', assessment())],
      c,
      obligation(),
      T0,
    );
    expect(two.satisfied).toBe(true);
  });
  it('needs distinct reviewers when the contract asks for two acceptances', () => {
    const c = contract(['HUMAN_ATTESTED'], {
      minAccepted: 2,
      verification: {
        acceptableMethods: ['HUMAN_ATTESTED'],
        reviewerAuthority: {
          roleBinding: 'role-mapping:quality',
          permission: 'evidence.assess',
          independence: 'NOT_SUBMITTER',
          minAcceptances: 2,
        },
      },
    });
    const same = [head('a', assessment()), head('b', assessment())];
    expect(evaluateGate(same, c, obligation(), T0).satisfied).toBe(false);
    const distinct = [
      head('a', assessment()),
      head('b', assessment({ assessorAccountId: 'reviewer-2' })),
    ];
    expect(evaluateGate(distinct, c, obligation(), T0).satisfied).toBe(true);
  });
  it('reports REQUIRES_REVIEW obligations as such when evidence no longer satisfies', () => {
    expect(
      evaluateGate(
        [head('a', assessment({ scopeHash: OTHER_SCOPE }))],
        contract(),
        obligation({ status: 'REQUIRES_REVIEW' }),
        T0,
      ),
    ).toMatchObject({ satisfied: false, blockReason: 'OBLIGATION_REQUIRES_REVIEW' });
  });
  it('uses one sentinel scope hash for runs without a scope', () => {
    expect(NO_SCOPE_HASH).toMatch(/^sha256:[0-9a-f]{64}$/);
  });
});

describe('evaluateGate: properties (S12-DR-041, design §5.4)', () => {
  it('P1: adding a record that is not accepted never turns unsatisfied into satisfied', () => {
    fc.assert(
      fc.property(arbHeads, arbContractSimple, arbAssessment, (heads, c, extra) => {
        fc.pre(!heads.some((h) => h.record.lineageId === 'evd_zzz'));
        const notAccepted = head('zzz', assessment({ ...extra, acceptance: 'REJECTED' }));
        const before = evaluateGate(heads, c, obligation(), T0);
        const after = evaluateGate([...heads, notAccepted], c, obligation(), T0);
        expect(!before.satisfied ? !after.satisfied : true).toBe(true);
        // Nor does it turn a satisfied gate unsatisfied.
        expect(before.satisfied ? after.satisfied : true).toBe(true);
      }),
      { numRuns: RUNS },
    );
  });
  it('P2: the verdict depends only on the rows and the evaluation time, not on their order', () => {
    fc.assert(
      fc.property(
        arbHeads,
        arbContractSimple,
        fc.integer({ min: 0, max: 1000 }),
        (heads, c, shuffleSeed) => {
          const reversed = [...heads].reverse();
          const k = shuffleSeed % Math.max(1, heads.length);
          const rotated = [...heads.slice(k), ...heads.slice(0, k)];
          const a = evaluateGate(heads, c, obligation(), T0);
          expect(evaluateGate(reversed, c, obligation(), T0)).toEqual(a);
          expect(evaluateGate(rotated, c, obligation(), T0)).toEqual(a);
          expect(evaluateGate(heads, c, obligation(), T0)).toEqual(a);
        },
      ),
      { numRuns: RUNS },
    );
  });
  it('P3: expiry is monotonic: satisfied later implies satisfied earlier', () => {
    fc.assert(
      fc.property(
        arbHeads,
        arbContractSimple,
        fc.integer({ min: 0, max: 2 * 86_400_000 }),
        fc.integer({ min: 0, max: 2 * 86_400_000 }),
        (heads, c, d1, d2) => {
          const early = T0 - 86_400_000 + d1;
          const late = early + d2;
          const atLate = evaluateGate(heads, c, obligation(), late).satisfied;
          const atEarly = evaluateGate(heads, c, obligation(), early).satisfied;
          expect(!atLate || atEarly).toBe(true);
        },
      ),
      { numRuns: RUNS },
    );
  });
  it('P4: unverified or non-verifiable evidence never satisfies a contract excluding those methods', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.constantFrom<EvidenceVerificationMethod>(
            'SUBMITTED_UNVERIFIED',
            'NOT_VERIFIABLE_BY_CONFIGURED_METHOD',
          ),
          { minLength: 1, maxLength: 5 },
        ),
        fc.constantFrom<EvidenceAcceptance>('ACCEPTED', 'PENDING'),
        (methods, acceptance) => {
          const heads = methods.map((m, i) =>
            head(`l${String(i)}`, assessment({ verificationMethod: m, acceptance })),
          );
          expect(
            evaluateGate(heads, contract(['HUMAN_ATTESTED']), obligation(), T0).satisfied,
          ).toBe(false);
        },
      ),
      { numRuns: RUNS },
    );
  });
  it('a satisfied verdict only ever cites accepted, in-scope, fresh, acceptable evidence', () => {
    fc.assert(
      fc.property(arbHeads, arbContractSimple, (heads, c) => {
        const v = evaluateGate(heads, c, obligation(), T0);
        const cited = v.satisfied ? v.accepted : [];
        expect(v.satisfied ? v.accepted.length >= c.minAccepted : true).toBe(true);
        for (const { record, assessment: a } of cited) {
          expect(record.recordKind).not.toBe('WITHDRAWAL');
          expect(record.contractRef).toBe(REF);
          expect(a.acceptance).toBe('ACCEPTED');
          expect(a.scopeHash).toBe(SCOPE);
          expect(c.verification.acceptableMethods).toContain(a.verificationMethod);
          expect(a.freshnessValidUntilMs === null || a.freshnessValidUntilMs > T0).toBe(true);
        }
      }),
      { numRuns: RUNS },
    );
  });
});
