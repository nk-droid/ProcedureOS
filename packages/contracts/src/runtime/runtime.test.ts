import { describe, expect, it } from 'vitest';
import type { Instant } from '../time.js';
import { CANONICAL_ENUMS } from '../enums.js';
import { buildEventRegistry } from '../event-registry.js';
import {
  CONTEXT_CHECKPOINT_KINDS,
  EXECUTION_TERMINAL_STATES,
  ExecutionStarted,
  OBLIGATION_TERMINAL_STATUSES,
  RUNTIME_CHECKPOINT_KINDS,
  RUNTIME_COMMANDS,
  RUNTIME_EVENTS,
  RUNTIME_QUERIES,
  RUNTIME_REJECTION_PRECEDENCE,
  RecordObligationDispositionPayload,
  STEP_TERMINAL_STATES,
  StartExecutionPayload,
  StepStateChanged,
  TypedDecisionInput,
  contextResolutionFor,
  firstRuntimeRejection,
  runtimeQueryJsonSchemas,
} from './index.js';

const RUN = 'run_01JF0000000000000000000000';
const STEP = 'stp_01JF0000000000000000000000';
const OBL = 'obl_01JF0000000000000000000000';

/** A minimal valid payload per command, used to probe strictness. */
const VALID_PAYLOADS: Record<keyof typeof RUNTIME_COMMANDS, Record<string, unknown>> = {
  startExecution: { procedureKey: 'procedureos.manufacturing.supplier-quality', inputs: {} },
  startStep: { runId: RUN, stepId: STEP },
  completeStep: { runId: RUN, stepId: STEP },
  pauseExecution: { runId: RUN, reason: 'supplier audit' },
  resumeExecution: { runId: RUN, reason: 'audit done' },
  cancelExecution: { runId: RUN, reason: 'duplicate request' },
  refreshExecutionContext: { runId: RUN },
  evaluateQualificationObligations: { runId: RUN },
  recordObligationDisposition: {
    runId: RUN,
    expectedRevisions: { decisionRevision: 1, obligationRevision: 2 },
    items: [{ obligationId: OBL, action: 'REOPEN_WORK', reason: 'redo the review' }],
  },
};

describe('runtime command payloads (T10-003)', () => {
  const commands = Object.entries(RUNTIME_COMMANDS);

  it.each(commands)('%s accepts its minimal payload', (name, entry) => {
    expect(
      entry.payload.safeParse(VALID_PAYLOADS[name as keyof typeof RUNTIME_COMMANDS]).success,
    ).toBe(true);
  });

  it.each(commands)('%s rejects unknown keys and client identity fields', (name, entry) => {
    const valid = VALID_PAYLOADS[name as keyof typeof RUNTIME_COMMANDS];
    for (const extra of [
      { tenantId: 'tnt_01JF0000000000000000000000' },
      { accountId: 'x' },
      { y: 1 },
    ]) {
      expect(entry.payload.safeParse({ ...valid, ...extra }).success).toBe(false);
    }
  });

  it('refuses identity fields smuggled in as input names', () => {
    for (const name of ['tenantId', 'accountId', 'cloudId']) {
      const parsed = StartExecutionPayload.safeParse({
        procedureKey: 'p.key',
        inputs: { [name]: 'x' },
      });
      expect(parsed.success).toBe(false);
    }
  });

  it('takes decimals as strings and rejects binary floats anywhere in an input (D-23)', () => {
    const parse = (inputs: Record<string, unknown>) =>
      StartExecutionPayload.safeParse({ procedureKey: 'p.key', inputs }).success;
    expect(parse({ amount: '12.50', count: 3, flags: [true], nested: { n: 2 } })).toBe(true);
    expect(parse({ amount: 12.5 })).toBe(false);
    expect(parse({ nested: { values: [1, 2.25] } })).toBe(false);
    expect(parse({ big: 2 ** 60 })).toBe(false);
  });

  it('rejects malformed input names and namespaces', () => {
    const base = { procedureKey: 'p.key', inputs: {} };
    expect(StartExecutionPayload.safeParse({ ...base, inputs: { 'Bad-Name': 1 } }).success).toBe(
      false,
    );
    expect(StartExecutionPayload.safeParse({ ...base, namespace: 'demo:northstar' }).success).toBe(
      true,
    );
    expect(StartExecutionPayload.safeParse({ ...base, namespace: 'prod' }).success).toBe(false);
  });

  it('needs a 20-character reason to retire and a distinct obligation per item', () => {
    const base = VALID_PAYLOADS.recordObligationDisposition;
    const item = (action: string, reason: string) => ({ obligationId: OBL, action, reason });
    const parse = (items: unknown[]) =>
      RecordObligationDispositionPayload.safeParse({ ...base, items }).success;
    expect(parse([item('RETIRE', 'too short')])).toBe(false);
    expect(parse([item('RETIRE', 'finding closed by the control owner')])).toBe(true);
    expect(parse([item('REOPEN_WORK', 'a'), item('RETIRE', 'finding closed by owner x')])).toBe(
      false,
    );
    expect(parse([])).toBe(false);
  });

  it('requires decision and obligation revisions on a disposition (S10-DR-063)', () => {
    const rest = { ...VALID_PAYLOADS.recordObligationDisposition };
    delete rest['expectedRevisions'];
    expect(RecordObligationDispositionPayload.safeParse(rest).success).toBe(false);
  });
});

describe('runtime views', () => {
  it('keeps a non-known decision input null (INV-05)', () => {
    const input = {
      name: 'applicableQualityRisk',
      type: 'tribool',
      factIds: [],
      sourceRefs: [],
      provenanceClass: 'AUTHORITATIVE_SOURCE',
      verificationStatus: 'VERIFIED_BY_AUTHORITATIVE_SOURCE',
      queryMethods: ['DIRECT_SOURCE_API'],
    };
    expect(TypedDecisionInput.safeParse({ ...input, value: true, state: 'known' }).success).toBe(
      true,
    );
    expect(TypedDecisionInput.safeParse({ ...input, value: null, state: 'unknown' }).success).toBe(
      true,
    );
    expect(TypedDecisionInput.safeParse({ ...input, value: false, state: 'unknown' }).success).toBe(
      false,
    );
  });
});

describe('runtime events (S00 envelope + P9 fields)', () => {
  const envelope = {
    eventId: 'obx_01JF0000000000000000000000',
    tenantId: 'tnt_01JF0000000000000000000000',
    aggregate: { type: 'execution_run', id: RUN, revision: 1 },
    occurredAt: '2026-12-16T09:00:00.000Z' as Instant,
    correlationId: 'cor_01JF0000000000000000000000',
    causationId: null,
    dataOrigin: 'SYNTHETIC',
  } as const;
  const stepData = {
    stepId: STEP,
    runId: RUN,
    nodeId: 'containment',
    nodeType: 'human_task' as const,
    from: 'READY' as const,
    to: 'ASSIGNED' as const,
    attempt: 1,
    activationKind: 'GRAPH' as const,
    exceptionPath: false,
  };

  it('registers every S10 event against the S00 catalog', () => {
    expect(buildEventRegistry(RUNTIME_EVENTS).size).toBe(7);
  });

  it('builds strictly and parses additive fields from newer producers', () => {
    const built = StepStateChanged.build({ ...envelope, data: stepData });
    expect(built).toMatchObject({ eventType: 'StepStateChanged', schemaVersion: '1' });
    expect(() =>
      StepStateChanged.build({ ...envelope, data: { ...stepData, extra: 1 } as typeof stepData }),
    ).toThrow();
    expect(StepStateChanged.parse({ ...built, data: { ...built.data, extra: 1 } }).data).toEqual(
      built.data,
    );
  });

  it('carries the pinned version and hash on ExecutionStarted (S10-AC-001)', () => {
    const event = ExecutionStarted.build({
      ...envelope,
      data: {
        runId: RUN,
        procedureId: 'prc_01JF0000000000000000000000',
        versionId: 'pv_01JF0000000000000000000000',
        artifactHash: `sha256:${'a'.repeat(64)}`,
        initiatedBy: { type: 'USER', accountId: 'acct-requester' },
        dataOrigin: 'SYNTHETIC',
      },
    });
    expect(event.data.artifactHash).toMatch(/^sha256:/);
  });
});

describe('runtime vocabulary', () => {
  it('names terminal states that exist in the S00 enums', () => {
    for (const s of EXECUTION_TERMINAL_STATES) expect(CANONICAL_ENUMS.ExecutionState).toContain(s);
    for (const s of STEP_TERMINAL_STATES) expect(CANONICAL_ENUMS.StepState).toContain(s);
    for (const s of OBLIGATION_TERMINAL_STATUSES) {
      expect(CANONICAL_ENUMS.ObligationStatus).toContain(s);
    }
  });

  it('maps runtime checkpoint kinds onto S05 resolutions (S00 §19.3)', () => {
    for (const kind of CONTEXT_CHECKPOINT_KINDS) {
      expect(contextResolutionFor(kind)).toEqual({ purpose: 'CHECKPOINT', checkpoint: kind });
    }
    expect(contextResolutionFor('MANUAL_REFRESH')).toEqual({ purpose: 'ON_DEMAND' });
    expect(contextResolutionFor('BACKGROUND_REFRESH')).toEqual({ purpose: 'BACKGROUND_REFRESH' });
    expect(contextResolutionFor('MIGRATION')).toEqual({
      purpose: 'CHECKPOINT',
      checkpoint: 'CONTROLLED_APPROVAL',
    });
    expect(RUNTIME_CHECKPOINT_KINDS).not.toContain('SANDBOX');
  });

  it('orders rejections as S10-DR-064 lists them', () => {
    expect(RUNTIME_REJECTION_PRECEDENCE.flat()[0]).toBe('NOT_FOUND');
    expect(firstRuntimeRejection(['HOLD_ACTIVE', 'DECISION_SUPERSEDED', 'CONTEXT_STALE'])).toBe(
      'DECISION_SUPERSEDED',
    );
    expect(firstRuntimeRejection(['OBLIGATION_UNSATISFIED', 'HOLD_ACTIVE'])).toBe('HOLD_ACTIVE');
    expect(firstRuntimeRejection(['INTERNAL_ERROR', 'STEP_NOT_ACTIONABLE'])).toBe(
      'STEP_NOT_ACTIONABLE',
    );
    expect(firstRuntimeRejection([])).toBeUndefined();
  });

  it('publishes strict JSON Schemas for the read-only agent tools (D-17)', () => {
    const schemas = runtimeQueryJsonSchemas();
    expect(Object.keys(schemas).sort()).toEqual(Object.keys(RUNTIME_QUERIES).sort());
    expect(schemas.getExecution).toMatchObject({
      type: 'object',
      additionalProperties: false,
      required: ['runId'],
    });
    expect(schemas.getStepDetail).toMatchObject({ required: ['runId', 'stepId'] });
  });
});
