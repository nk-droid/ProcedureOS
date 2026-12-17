import { INTERNAL_RECORD_BOUNDARY_LABEL, sha256Canonical } from '@procedureos/contracts';
import type { TenantId } from '@procedureos/contracts';
import type { CommandOutcome } from '@procedureos/kernel';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { lit } from './support/procedure-db.js';
import { ACCOUNTS, plusDays } from './support/qualification.js';
import {
  NOW,
  adverseWorld,
  decisionPayload,
  normalWorld,
  startQualificationHarness,
} from './support/qualification-command.js';
import type { QualificationHarness } from './support/qualification-command.js';

/**
 * T13-018/T13-019/T13-023: `recordQualificationDecision` end to end over the kernel bus, with fakes
 * of S10 (the completion asks the real `QualificationGateway`), S11, S12, S05 and the IR reader.
 * F-NORMAL records QUALIFIED; F-ADVERSE records QUALIFIED_WITH_RESTRICTIONS with its restrictions
 * and ongoing condition, pinned to its decision basis and labelled internal. SEQ-07: a decision
 * before containment is satisfied is OBLIGATION_UNSATISFIED with the missing keys, audited as a
 * rejected command; a Jira status of Done counts for nothing. Refusals follow S10-DR-064.
 */

let h: QualificationHarness;
let tenant: TenantId;

const sql = <T extends Record<string, unknown>>(text: string) => h.tdb.postgres.sql<T>(text, []);

const ok = (outcome: CommandOutcome) => {
  if (!outcome.ok)
    throw new Error(`refused: ${outcome.rejection.code} ${outcome.rejection.reason ?? ''}`);
  return outcome.body;
};
const refusal = (outcome: CommandOutcome) => {
  if (outcome.ok) throw new Error('the decision was recorded');
  const r = outcome.rejection;
  return {
    code: r.code,
    stage: r.stage,
    reason: r.reason,
    fieldErrors: r.fieldErrors.map((f) => [f.path, f.code]),
  };
};

const recordsOf = (runId: string) =>
  sql<{ id: string; disposition: string; decision_basis_hash: string; valid_until: Date | null }>(
    `SELECT id, disposition, decision_basis_hash, valid_until FROM public.qualification_records
      WHERE run_id = ${lit(runId)}`,
  );

beforeAll(async () => {
  h = await startQualificationHarness();
});

afterAll(async () => {
  await h.stop();
});

beforeEach(async () => {
  await h.tdb.reset();
  tenant = await h.provisionTenant('cloud-a');
  h.completions.length = 0;
  h.checkpointRuns.length = 0;
  h.handoffs.length = 0;
  h.scopes.length = 0;
});

describe('F-NORMAL', () => {
  it('records QUALIFIED on the STANDARD route bounded by the evidence expiry', async () => {
    h.world = normalWorld();
    const body = ok(await h.decide(h.context(tenant), decisionPayload(h.world)));
    expect(body.result).toMatchObject({
      disposition: 'QUALIFIED',
      effectiveFrom: NOW,
      validUntil: plusDays(NOW, 365),
      restrictions: [],
      authorityMode: 'INTERNAL_RECORD',
      externalStatus: 'NOT_APPLICABLE',
      boundaryLabel: INTERNAL_RECORD_BOUNDARY_LABEL,
    });
    const [record] = await recordsOf(h.world.runId);
    expect(record).toMatchObject({
      disposition: 'QUALIFIED',
      valid_until: new Date(plusDays(NOW, 365)),
    });
    expect(h.completions.map((c) => [c.check.allowed, c.check.restrictionCount])).toEqual([
      [true, 0],
    ]);
    expect(h.handoffs).toEqual([]);
    // The reference procedure declares `qualification_decision`: the context is resolved again
    // before the clearance, so a decision never waits on a run-start snapshot that has aged out.
    expect(h.checkpointRuns).toEqual(['QUALIFICATION_DECISION']);
  });

  it('answers a replay with the stored response and refuses a second record for the decision', async () => {
    h.world = normalWorld();
    const ctx = h.context(tenant);
    const first = ok(await h.decide(ctx, decisionPayload(h.world), 'qualification-replay-0001'));
    const replay = await h.decide(ctx, decisionPayload(h.world), 'qualification-replay-0001');
    expect(replay).toMatchObject({ ok: true, replayed: true });
    expect(ok(replay).result).toEqual(first.result);
    expect(refusal(await h.decide(ctx, decisionPayload(h.world)))).toMatchObject({
      code: 'CONFLICT_STALE_REVISION',
      reason: 'DECISION_ALREADY_RECORDED',
    });
    expect(await recordsOf(h.world.runId)).toHaveLength(1);
  });
});

describe("the server's scope version (PRG-DEC-02)", () => {
  /** A run that pins no `qsc_`: S13 derives it from the snapshot when it records the decision. */
  const unpinnedWorld = () => {
    const world = normalWorld();
    if (world.scope !== null) world.scope = { ...world.scope, scopeVersionId: null };
    return world;
  };
  const scopeOfRecord = async (recordId: string) => {
    const [row] = await sql<{ scope_id: string; run_id: string; scope_hash: string }>(
      `SELECT r.scope_id, s.run_id, s.scope_hash FROM public.qualification_records r
         JOIN public.qualification_scopes s ON s.id = r.scope_id
        WHERE r.id = ${lit(recordId)}`,
    );
    return row;
  };

  const recordIdOf = (outcome: CommandOutcome) =>
    (ok(outcome).result as { recordId: string }).recordId;

  it('derives the version when the run pins none and names it again for the same scope', async () => {
    h.world = unpinnedWorld();
    const firstRun = h.world.runId;
    const scopeHash = h.world.scope?.scopeHash;
    const first = recordIdOf(await h.decide(h.context(tenant), decisionPayload(h.world)));
    const firstScope = await scopeOfRecord(first);
    expect(firstScope).toMatchObject({ run_id: firstRun, scope_hash: scopeHash });
    expect(firstScope?.scope_id).toMatch(/^qsc_/);
    expect(h.scopes).toEqual([{ scopeVersionId: firstScope?.scope_id, scopeHash }]);
    expect(h.completions.map((c) => c.check.allowed)).toEqual([true]);

    // Another run over the same snapshot scope supersedes the record on the same version.
    h.world = { ...unpinnedWorld(), scope: h.world.scope };
    const second = recordIdOf(
      await h.decide(h.context(tenant), decisionPayload(h.world, { supersedesRecordId: first })),
    );
    expect((await scopeOfRecord(second))?.scope_id).toBe(firstScope?.scope_id);
    expect(await sql(`SELECT id FROM public.qualification_scopes`)).toHaveLength(1);
  });

  it('refuses a version the client names when the run pins none', async () => {
    h.world = unpinnedWorld();
    expect(
      refusal(
        await h.decide(
          h.context(tenant),
          decisionPayload(h.world, { scopeVersionId: 'qsc_01JF0000000000000000009999' }),
        ),
      ),
    ).toMatchObject({ code: 'CONFLICT_STALE_REVISION' });
    expect(await recordsOf(h.world.runId)).toHaveLength(0);
  });
});

describe('F-ADVERSE (T13-019, T13-023)', () => {
  it('records QUALIFIED_WITH_RESTRICTIONS with its restrictions and ongoing condition', async () => {
    h.world = adverseWorld();
    const payload = decisionPayload(h.world);
    const body = ok(await h.decide(h.context(tenant), payload));
    const result = body.result as Record<string, unknown> & {
      recordId: string;
      decisionBasisHash: string;
      restrictions: { kind: string; isCondition: boolean; dueAt?: string }[];
    };
    expect(result).toMatchObject({
      disposition: 'QUALIFIED_WITH_RESTRICTIONS',
      effectiveFrom: NOW,
      validUntil: plusDays(NOW, 7),
      authorityMode: 'INTERNAL_RECORD',
      boundaryLabel: INTERNAL_RECORD_BOUNDARY_LABEL,
    });
    expect(result.restrictions.map((r) => [r.kind, r.isCondition, r.dueAt])).toEqual([
      ['PERMITTED_USE', false, undefined],
      ['RECEIVING_INSPECTION_REQUIRED', false, undefined],
      ['NAMED_QUALITY_OWNER', false, undefined],
      ['EFFECTIVENESS_FOLLOW_UP', true, plusDays(NOW, 7)],
    ]);

    const condition = h.world.obligations.find((o) => o.key === 'effectivenessFollowUp');
    const followUps = payload['conditionFollowUps'] as { capaLinkId: string }[];
    expect(h.handoffs).toEqual([
      {
        obligationId: condition?.obligationId,
        handoff: {
          obligationKey: 'effectivenessFollowUp',
          linkedCaseRef: followUps[0]?.capaLinkId,
          ownerRef: `user:${ACCOUNTS.decider}`,
          dueAt: plusDays(NOW, 7),
          breachPolicyRef: 'ON_HOLD',
        },
      },
    ]);
    expect(h.completions[0]?.check).toMatchObject({ allowed: true, restrictionCount: 4 });

    // Pinned: the record, the audit row and the result carry one basis hash.
    const [record] = await sql<{ decision_basis: unknown; decision_basis_hash: string }>(
      `SELECT decision_basis, decision_basis_hash FROM public.qualification_records
        WHERE id = ${lit(result.recordId)}`,
    );
    expect(record?.decision_basis_hash).toBe(result.decisionBasisHash);
    expect(sha256Canonical(record?.decision_basis)).toBe(result.decisionBasisHash);
    expect(record?.decision_basis).toMatchObject({
      decision: { route: 'ENHANCED', matchedRuleIds: ['applicableQualityRisk'] },
      findings: [{ findingKey: 'finding-open-1', applicability: 'APPLICABLE' }],
      evidence: { source: 'EVIDENCE_BUNDLE' },
      authority: { mode: 'INTERNAL_RECORD', boundaryLabel: INTERNAL_RECORD_BOUNDARY_LABEL },
    });
    const audits = await sql<{
      kind: string;
      action: string;
      payload: Record<string, unknown> | null;
    }>(
      `SELECT kind, action, payload FROM kernel.audit_events
        WHERE tenant_id = ${lit(tenant)} ORDER BY seq`,
    );
    expect(audits.map((a) => [a.kind, a.action])).toEqual([
      ['COMMAND', 'recordQualificationDecision'],
      ['TRANSITION', 'qualification.decisionRecorded'],
    ]);
    expect(audits[1]?.payload).toMatchObject({
      recordId: result.recordId,
      decisionBasisHash: result.decisionBasisHash,
      boundaryLabel: INTERNAL_RECORD_BOUNDARY_LABEL,
      restrictionCount: 4,
    });
    expect(JSON.stringify(audits)).not.toContain('Synthetic rationale');
    const [event] = await sql<{ event_type: string }>(
      `SELECT event_type FROM kernel.outbox_events WHERE tenant_id = ${lit(tenant)}`,
    );
    expect(event?.event_type).toBe('QualificationDecisionRecorded');
  });
});

describe('SEQ-07: decided before containment is satisfied', () => {
  it('refuses with OBLIGATION_UNSATISFIED, lists the missing keys and audits the attempt', async () => {
    h.world = adverseWorld();
    const containment = h.world.obligations.find((o) => o.key === 'containment');
    if (containment !== undefined) containment.status = 'ACTIVE';
    expect(containment?.jiraStatus).toBe('Done');

    const ctx = h.context(tenant);
    const outcome = await h.decide(ctx, decisionPayload(h.world));
    expect(refusal(outcome)).toEqual({
      code: 'OBLIGATION_UNSATISFIED',
      stage: 'S12',
      reason: 'EXECUTION_GATE_UNSATISFIED',
      fieldErrors: [
        ['obligations.containment', 'CUSTOM:OBLIGATION_UNSATISFIED'],
        ['reasons[0]', 'CUSTOM:EXECUTION_GATE_UNSATISFIED'],
        ['reasons[1]', 'CUSTOM:CONTAINMENT_NOT_EVIDENCED'],
      ],
    });
    expect(await recordsOf(h.world.runId)).toEqual([]);
    expect(h.completions).toEqual([]);
    const rows = await sql<{
      kind: string;
      action: string;
      result: string;
      error_code: string;
      rejection_stage: string;
      field_errors: { path: string; code: string }[];
    }>(
      `SELECT kind, action, result, error_code, rejection_stage, field_errors
         FROM kernel.audit_events WHERE correlation_id = ${lit(ctx.correlationId)}`,
    );
    expect(rows).toEqual([
      {
        kind: 'REJECTION',
        action: 'recordQualificationDecision',
        result: 'REJECTED',
        error_code: 'OBLIGATION_UNSATISFIED',
        rejection_stage: 'S12',
        field_errors: expect.arrayContaining([
          { path: '*', code: 'CUSTOM:OBLIGATION_UNSATISFIED' },
        ]) as unknown,
      },
    ]);
  });

  it('lists every missing gate and ignores a Jira status sent with the decision', async () => {
    h.world = adverseWorld();
    for (const o of h.world.obligations) {
      if (o.key === 'containment' || o.key === 'complianceReview') o.status = 'ACTIVE';
    }
    expect(
      refusal(await h.decide(h.context(tenant), decisionPayload(h.world))).fieldErrors,
    ).toEqual(
      expect.arrayContaining([
        ['obligations.complianceReview', 'CUSTOM:OBLIGATION_UNSATISFIED'],
        ['obligations.containment', 'CUSTOM:OBLIGATION_UNSATISFIED'],
      ]),
    );
    expect(
      refusal(await h.decide(h.context(tenant), decisionPayload(h.world, { jiraStatus: 'Done' }))),
    ).toMatchObject({ code: 'VALIDATION_FAILED' });
  });
});

describe('refusal precedence (S10-DR-064)', () => {
  /** An adverse run with containment still open, so OBLIGATION_UNSATISFIED is always pending. */
  function openContainment() {
    h.world = adverseWorld();
    const containment = h.world.obligations.find((o) => o.key === 'containment');
    if (containment !== undefined) containment.status = 'ACTIVE';
  }
  const codeOf = async (accountId: string = ACCOUNTS.decider, payload = decisionPayload(h.world)) =>
    refusal(await h.decide(h.context(tenant, accountId), payload)).code;

  it('puts an unknown run before the decider independence', async () => {
    openContainment();
    expect(
      await codeOf(
        ACCOUNTS.qualityReviewer,
        decisionPayload(h.world, { runId: 'run_01JF0000000000000000009999' }),
      ),
    ).toBe('NOT_FOUND');
  });

  it('puts the decider independence before the runtime refusals', async () => {
    openContainment();
    h.world.runtimeRefusal = 'STEP_NOT_ACTIONABLE';
    expect(await codeOf(ACCOUNTS.qualityReviewer)).toBe('SOD_VIOLATION');
  });

  it('passes the runtime refusals through ahead of the obligations', async () => {
    for (const code of [
      'STEP_NOT_ACTIONABLE',
      'DECISION_SUPERSEDED',
      'CONTEXT_STALE',
      'HOLD_ACTIVE',
    ] as const) {
      openContainment();
      h.world.runtimeRefusal = code;
      expect(await codeOf()).toBe(code);
    }
  });

  it('puts a stale scope version and an ambiguous scope before the obligations', async () => {
    openContainment();
    expect(
      await codeOf(
        ACCOUNTS.decider,
        decisionPayload(h.world, { scopeVersionId: 'qsc_01JF0000000000000000009999' }),
      ),
    ).toBe('CONFLICT_STALE_REVISION');
    openContainment();
    if (h.world.scope !== null) h.world.scope = { ...h.world.scope, resolution: 'AMBIGUOUS' };
    expect(await codeOf()).toBe('SCOPE_AMBIGUOUS');
    openContainment();
    h.world.scope = null;
    expect(await codeOf()).toBe('SCOPE_AMBIGUOUS');
  });

  it('refuses a disposition the pinned IR does not permit on the route', async () => {
    h.world = normalWorld();
    expect(
      await codeOf(
        ACCOUNTS.decider,
        decisionPayload(h.world, { requestedDisposition: 'QUALIFIED_WITH_RESTRICTIONS' }),
      ),
    ).toBe('DISPOSITION_NOT_PERMITTED');
    h.world.route = 'ENHANCED';
    expect(await codeOf()).toBe('DISPOSITION_NOT_PERMITTED');
  });
});
