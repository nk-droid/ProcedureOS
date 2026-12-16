import type { DispositionCheck, Instant, QualificationDisposition } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { Harness } from '../support/harness.js';
import { field, supplierQualificationIr } from '../support/reference.js';

/*
 * The S19 reference procedure v1.0.0 (IF-43) through the reducer in memory (T10-008, T10-014):
 * QR-101 with NCR-204 open routes ENHANCED and ends qualified with restrictions; a clear context
 * routes STANDARD and ends qualified; an unresolved scope routes CONTEXT_REVIEW. S11, S12 and S13
 * answers are fixed, as the shell would pass them.
 */

const s = (v: string) => ({ t: 'string', v }) as const;
const QR_101 = {
  qualificationRequestKey: s('QR-101'),
  supplierId: s('SUP-1001'),
  supplierSiteId: s('SITE-07'),
  receivingPlantId: s('PLANT-02'),
  componentId: s('CMP-0055'),
  componentRevision: s('C'),
  declaredCriticality: { t: 'enum', v: 'high' },
} as const;

const NCR_204 = { applicableUnresolvedFinding: field(true, { objectKey: 'NCR-204' }) };
const UNRESOLVED = {
  scopeResolved: field(null),
  state: field('unknown', { valueState: 'SYSTEM' }),
};

function run(): Harness {
  return new Harness(supplierQualificationIr(), QR_101);
}

function check(disposition: QualificationDisposition, handoffs: string[]): DispositionCheck {
  return {
    allowed: true,
    reasons: [],
    authorityMode: 'INTERNAL_RECORD',
    externalApplication: { required: false, status: 'NOT_APPLICABLE' },
    restrictionCount: disposition === 'QUALIFIED_WITH_RESTRICTIONS' ? 1 : 0,
    conditionHandoffs: handoffs.map((obligationKey) => ({
      obligationKey,
      linkedCaseRef: 'CAPA-88',
      ownerRef: 'acct-0004',
      dueAt: '2026-12-17T12:00:00.000Z' as Instant,
      breachPolicyRef: 'hold_qualification',
    })),
  };
}

/** S13 records the decision on `recordQualificationDecision` (E16). */
function recordDecision(h: Harness, disposition: QualificationDisposition, handoffs: string[]) {
  const step = h.step('recordQualificationDecision');
  return h.send({
    kind: 'CONTROLLED_STEP_COMPLETED',
    stepId: step.stepId,
    outcome: {
      kind: 'QUALIFICATION_DECISION',
      qualificationRecordId: 'qlr_01JF0000000000000000000001',
      disposition,
    },
    clearance: { ...h.clearance(step.stepId), action: 'QUALIFICATION_DECISION' },
    check: check(disposition, handoffs),
    by: { type: 'USER', accountId: 'acct-0005' },
  });
}

/** Identity evidence, finance approval: the tail both qualifying routes share. */
function qualifyingTail(h: Harness) {
  expect(h.activate('collectSupplierIdentity').ok).toBe(true);
  expect(h.complete('collectSupplierIdentity', [h.evidenceFor('supplierIdentity')]).ok).toBe(true);
  expect(h.activate('financeApproval').ok).toBe(true);
  expect(h.approve('financeApproval').ok).toBe(true);
  expect(h.step('recordQualificationDecision').state).toBe('READY');
}

const keys = (h: Harness) => h.state.obligations.map((o) => o.key).sort();

describe('reference procedure v1.0.0 in memory (T10-008, IF-43)', () => {
  it('QR-101 with NCR-204 routes ENHANCED and ends QUALIFIED_WITH_RESTRICTIONS', () => {
    const h = run();
    expect(h.decide(NCR_204).ok).toBe(true);
    expect(h.step('resolveScope')).toMatchObject({ state: 'COMPLETED', outcome: 'VALID' });
    expect(h.step('evaluateQualityContext')).toMatchObject({ outcome: 'ENHANCED' });
    expect(h.step('collectContainment').state).toBe('READY');
    expect(keys(h)).toEqual([
      'complianceReview',
      'containment',
      'effectivenessFollowUp',
      'financeApproval',
      'independentQuality',
      'restrictedDisposition',
      'supplierIdentity',
    ]);

    // SEQ-07: qualifying ahead of containment names every gate still open.
    expect(recordDecision(h, 'QUALIFIED_WITH_RESTRICTIONS', [])).toMatchObject({
      ok: false,
      rejection: {
        code: 'OBLIGATION_UNSATISFIED',
        obligationKeys: [
          'complianceReview',
          'containment',
          'financeApproval',
          'independentQuality',
          'restrictedDisposition',
          'supplierIdentity',
        ],
      },
    });
    // Approving the quality review ahead of containment names containment only.
    expect(h.approve('qualityReview')).toMatchObject({
      ok: false,
      rejection: { code: 'OBLIGATION_UNSATISFIED', obligationKeys: ['containment'] },
    });

    h.activate('collectContainment');
    // Its own evidence missing stays an evidence rejection.
    expect(h.complete('collectContainment')).toMatchObject({
      ok: false,
      rejection: { code: 'EVIDENCE_NOT_ACCEPTED' },
    });
    expect(h.complete('collectContainment', [h.evidenceFor('containment')]).ok).toBe(true);
    for (const node of ['qualityReview', 'complianceReview', 'approveRestrictedDisposition']) {
      expect(h.activate(node).ok).toBe(true);
      expect(h.approve(node).ok).toBe(true);
    }
    qualifyingTail(h);
    expect(recordDecision(h, 'QUALIFIED_WITH_RESTRICTIONS', ['effectivenessFollowUp']).ok).toBe(
      true,
    );
    expect(h.step('recordQualificationDecision').outcome).toBe('SUCCEEDED');
    expect(h.step('endQualifiedWithRestrictions').state).toBe('COMPLETED');
    expect(h.step('endQualified').state).toBe('SKIPPED');
    expect(h.state.run).toMatchObject({
      state: 'COMPLETED',
      terminal: { outcome: 'SUCCESS' },
      finalDecisionAck: { status: 'INTERNAL_RECORDED' },
    });
    expect(h.obligation('containment').status).toBe('SATISFIED');
    expect(h.obligation('effectivenessFollowUp')).toMatchObject({ trackedOnQualification: true });
  });

  it('a clear context routes STANDARD and ends QUALIFIED', () => {
    const h = run();
    expect(h.decide().ok).toBe(true);
    expect(h.step('evaluateQualityContext').outcome).toBe('STANDARD');
    expect(h.step('collectContainment').state).toBe('SKIPPED');
    expect(keys(h)).toEqual(['financeApproval', 'supplierIdentity']);
    qualifyingTail(h);
    expect(recordDecision(h, 'QUALIFIED', []).ok).toBe(true);
    expect(h.step('endQualified').state).toBe('COMPLETED');
    expect(h.state.run).toMatchObject({ state: 'COMPLETED', terminal: { outcome: 'SUCCESS' } });
  });

  it('an unresolved scope routes CONTEXT_REVIEW; a refreshed clear context re-routes it', () => {
    const h = run();
    expect(h.decide(UNRESOLVED).ok).toBe(true);
    expect(h.step('evaluateQualityContext').outcome).toBe('CONTEXT_REVIEW');
    expect(h.step('contextReview').state).toBe('READY');
    expect(h.state.obligations.map((o) => o.key)).not.toContain('containment');
    h.activate('contextReview');

    // The source was fixed and a refresh decided STANDARD: re-evaluation follows it.
    expect(h.decide({}, 'MANUAL_REFRESH').ok).toBe(true);
    expect(h.state.run.blockReasons).toEqual([]);
    expect(h.complete('contextReview', [], 'REEVALUATE').ok).toBe(true);
    expect(h.step('reevaluateQualityContext').outcome).toBe('STANDARD');
    expect(h.step('collectSupplierIdentity').state).toBe('READY');
  });

  it('an unresolved scope closed unresolved ends with exception, never qualified', () => {
    const h = run();
    h.decide(UNRESOLVED);
    h.activate('contextReview');
    expect(h.complete('contextReview', [], 'CLOSE_UNRESOLVED').ok).toBe(true);
    expect(h.state.run).toMatchObject({
      state: 'COMPLETED_WITH_EXCEPTION',
      terminal: { outcome: 'EXCEPTION' },
    });
    expect(h.step('endContextUnresolved').state).toBe('COMPLETED');
  });
});
