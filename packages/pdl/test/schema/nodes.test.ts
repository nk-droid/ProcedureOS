import { describe, expect, it } from 'vitest';
import {
  gatedNodeConstructs,
  NODE_OUTCOMES,
  nodeFailureOutcomes,
  nodeOutcomeTokens,
  NodeSchema,
  normalizeOn,
  PdlDocumentSchema,
  StepsSchema,
  TransitionsSchema,
  type PdlNode,
} from '../../src/index.js';
import { fullDocument, issues } from './support.js';

const base = (id: string, type: string) => ({ id, type, name: `Node ${id}` });

/** One valid node of each of the 13 types. */
const ALL_NODES: Record<string, unknown>[] = [
  { ...base('start', 'start'), initiatorRoles: ['requester'] },
  {
    ...base('collect', 'human_task'),
    instructions: 'Collect the batch record.',
    assignment: { role: 'operator', strategy: 'from_input', fromInput: 'inputs.operator' },
    form: 'batchForm',
    outcomes: ['DONE', 'NEEDS_INFO'],
    evidence: [{ contract: 'evidence:batch-record@1.0.0', requiredWhen: { obligation: 'record' } }],
    'x-layout': { x: 10, y: 20 },
  },
  {
    ...base('approve', 'approval'),
    approverRole: 'qaLead',
    sod: { forbidRequester: true, forbidPerformersOf: ['collect'] },
    form: 'form:approval-note@1.0.0',
    requireCommentOn: ['REJECT'],
  },
  { ...base('route', 'decision'), evaluate: 'decisionRules' },
  {
    ...base('post', 'service_action'),
    action: 'action:jira.createIssue@1.0.0',
    inputs: { summary: "'Batch released'" },
    set: { issueKey: 'nodes.post.output.key' },
    retry: { maxAttempts: 3, backoff: { initial: 'PT5S', multiplier: 2, max: 'PT10M' } },
    timeout: { after: 'PT30S' },
    idempotency: { scope: 'run_node' },
    onFailure: { raise: 'integrationFailure' },
  },
  {
    ...base('check', 'validation'),
    checks: [
      { id: 'qty', when: 'inputs.qty > 0', message: 'Quantity is positive.', severity: 'error' },
    ],
  },
  {
    ...base('evidence', 'evidence_collection'),
    assignment: { role: 'operator' },
    evidence: [{ contract: 'evidence:photo@1.0.0', minItems: 2 }],
  },
  { ...base('pause', 'wait'), for: 'timer', timer: { after: 'PT1H' } },
  { ...base('fork', 'parallel_split') },
  {
    ...base('merge', 'parallel_join'),
    split: 'fork',
    policy: 'n_of_m',
    n: 1,
    onRemaining: 'cancel',
  },
  { ...base('child', 'subprocedure'), procedure: 'procedure:quality.inspect@1.0.0' },
  {
    ...base('undo', 'compensation'),
    compensates: 'post',
    action: 'action:jira.deleteIssue@1.0.0',
    authorizationRole: 'qaLead',
    trigger: 'manual_authorized',
  },
  { ...base('done', 'end'), outcome: 'success', disposition: 'QUALIFIED' },
];

describe('node schemas (§4.2, S06-DR-014)', () => {
  it('accepts one node of every type', () => {
    expect(ALL_NODES.map((node) => node['type'])).toHaveLength(13);
    expect(issues(StepsSchema, ALL_NODES)).toEqual([]);
  });

  it('keeps x- keys on nodes', () => {
    const [, task] = StepsSchema.parse(ALL_NODES);
    expect(task?.['x-layout']).toEqual({ x: 10, y: 20 });
  });

  it.each([
    ['unknown type', { ...base('a', 'aproval') }, 'INVALID_ENUM_VALUE /type'],
    ['missing type', { id: 'a', name: 'A' }, 'REQUIRED_FIELD_MISSING /type'],
    ['missing name', { id: 'a', type: 'start' }, 'REQUIRED_FIELD_MISSING /name'],
    ['bad id', { ...base('A', 'start') }, 'INVALID_IDENTIFIER /id'],
    ['unknown field', { ...base('a', 'start'), assignee: 'x' }, 'UNKNOWN_FIELD /assignee'],
    [
      'retry on start',
      { ...base('a', 'start'), retry: { maxAttempts: 2 } },
      'UNKNOWN_FIELD /retry',
    ],
    ['end outcome', { ...base('a', 'end'), outcome: 'done' }, 'INVALID_ENUM_VALUE /outcome'],
    [
      'disposition on failure',
      { ...base('a', 'end'), outcome: 'failure', disposition: 'QUALIFIED' },
      'INVALID_FIELD_TYPE /disposition',
    ],
    [
      'approval mode',
      { ...base('a', 'approval'), approverRole: 'qa', mode: 'majority' },
      'INVALID_ENUM_VALUE /mode',
    ],
    [
      'quorum missing',
      { ...base('a', 'approval'), approverRole: 'qa', mode: 'quorum' },
      'REQUIRED_FIELD_MISSING /quorum',
    ],
    [
      'comment outcome',
      { ...base('a', 'approval'), approverRole: 'qa', requireCommentOn: ['APPROVE'] },
      'INVALID_ENUM_VALUE /requireCommentOn/0',
    ],
    [
      'evidence missing',
      { ...base('a', 'evidence_collection'), assignment: { role: 'qa' } },
      'REQUIRED_FIELD_MISSING /evidence',
    ],
    [
      'from_input without fromInput',
      { ...base('a', 'human_task'), assignment: { role: 'qa', strategy: 'from_input' } },
      'REQUIRED_FIELD_MISSING /assignment/fromInput',
    ],
    [
      'duplicate outcomes',
      { ...base('a', 'human_task'), assignment: { role: 'qa' }, outcomes: ['DONE', 'DONE'] },
      'DUPLICATE_IDENTIFIER /outcomes/1',
    ],
    [
      'declared TIMED_OUT',
      { ...base('a', 'human_task'), assignment: { role: 'qa' }, outcomes: ['TIMED_OUT'] },
      'INVALID_ENUM_VALUE /outcomes/0',
    ],
    [
      'bad form ref',
      { ...base('a', 'human_task'), assignment: { role: 'qa' }, form: 'form:x' },
      'INVALID_VERSIONED_REF /form',
    ],
    [
      'join without n',
      { ...base('a', 'parallel_join'), split: 's', policy: 'n_of_m', onRemaining: 'cancel' },
      'REQUIRED_FIELD_MISSING /n',
    ],
    [
      'join any without onRemaining',
      { ...base('a', 'parallel_join'), split: 's', policy: 'any' },
      'REQUIRED_FIELD_MISSING /onRemaining',
    ],
    [
      'join all with onRemaining',
      { ...base('a', 'parallel_join'), split: 's', policy: 'all', onRemaining: 'cancel' },
      'INVALID_FIELD_TYPE /onRemaining',
    ],
    ['wait without timer', { ...base('a', 'wait'), for: 'timer' }, 'REQUIRED_FIELD_MISSING /timer'],
    [
      'evaluation with rules',
      { ...base('a', 'decision'), evaluate: 'decisionRules', evaluation: 'exclusive' },
      'INVALID_FIELD_TYPE /evaluation',
    ],
    [
      'duplicate checks',
      {
        ...base('a', 'validation'),
        checks: [
          { id: 'c', when: 'true', message: 'm', severity: 'error' },
          { id: 'c', when: 'true', message: 'm', severity: 'warning' },
        ],
      },
      'DUPLICATE_IDENTIFIER /checks/1/id',
    ],
  ])('rejects %s', (_name, node, expected) => {
    expect(issues(NodeSchema, node)).toEqual([expected]);
  });
});

describe('retry and timeout bounds (S06-DR-018)', () => {
  const action = (extra: Record<string, unknown>) => ({
    ...base('a', 'service_action'),
    action: 'action:x.y@1.0.0',
    ...extra,
  });

  it.each([
    [{ retry: { maxAttempts: 0 } }, 'VALUE_OUT_OF_RANGE /retry/maxAttempts'],
    [{ retry: { maxAttempts: 11 } }, 'VALUE_OUT_OF_RANGE /retry/maxAttempts'],
    [
      { retry: { maxAttempts: 2, backoff: { initial: 'PT0.5S', multiplier: 2, max: 'PT1M' } } },
      'VALUE_OUT_OF_RANGE /retry/backoff/initial',
    ],
    [
      { retry: { maxAttempts: 2, backoff: { initial: 'PT2H', multiplier: 2, max: 'PT1M' } } },
      'VALUE_OUT_OF_RANGE /retry/backoff/initial',
    ],
    [
      { retry: { maxAttempts: 2, backoff: { initial: 'PT1S', multiplier: 11, max: 'PT1M' } } },
      'VALUE_OUT_OF_RANGE /retry/backoff/multiplier',
    ],
    [
      { retry: { maxAttempts: 2, backoff: { initial: 'PT1S', multiplier: 2, max: 'P2D' } } },
      'VALUE_OUT_OF_RANGE /retry/backoff/max',
    ],
    [{ timeout: { after: 'P366D' } }, 'VALUE_OUT_OF_RANGE /timeout/after'],
    [{ timeout: { after: 'PT0S' } }, 'VALUE_OUT_OF_RANGE /timeout/after'],
    [{ timeout: { after: 'P1M' } }, 'INVALID_FIELD_TYPE /timeout/after'],
    [{ timeout: { after: 'PT1M', outcome: 'EXPIRED' } }, 'INVALID_ENUM_VALUE /timeout/outcome'],
  ])('rejects %j', (extra, expected) => {
    expect(issues(NodeSchema, action(extra))).toEqual([expected]);
  });

  it('accepts the bounds themselves', () => {
    const retry = { maxAttempts: 10, backoff: { initial: 'PT1H', multiplier: 10, max: 'P1D' } };
    expect(issues(NodeSchema, action({ retry, timeout: { after: 'P365D' } }))).toEqual([]);
    expect(
      issues(NodeSchema, action({ retry: { maxAttempts: 1 }, timeout: { after: 'PT1S' } })),
    ).toEqual([]);
  });
});

describe('outcome registry and feature gates', () => {
  const parsed = StepsSchema.parse(ALL_NODES);
  const byId = (id: string): PdlNode => {
    const node = parsed.find((candidate) => candidate.id === id);
    if (node === undefined) throw new Error(id);
    return node;
  };

  it('exposes exactly APPROVE, REJECT and REQUEST_CHANGES for approvals (S06-DR-016)', () => {
    expect(nodeOutcomeTokens(byId('approve'))).toEqual(['APPROVE', 'REJECT', 'REQUEST_CHANGES']);
    const timed = NodeSchema.parse({
      ...base('a', 'approval'),
      approverRole: 'qa',
      timeout: { after: 'P1D' },
    });
    expect(nodeOutcomeTokens(timed)).toEqual(['APPROVE', 'REJECT', 'REQUEST_CHANGES', 'TIMED_OUT']);
    expect(nodeFailureOutcomes(timed)).toEqual(['TIMED_OUT']);
    expect(nodeFailureOutcomes(byId('approve'))).toEqual([]);
  });

  it('lists tokens and failure outcomes per type', () => {
    expect(nodeOutcomeTokens(byId('collect'))).toEqual(['DONE', 'NEEDS_INFO']);
    expect(nodeOutcomeTokens(byId('post'))).toEqual(['SUCCEEDED', 'FAILED', 'TIMED_OUT']);
    expect(nodeFailureOutcomes(byId('post'))).toEqual(['FAILED']);
    expect(nodeOutcomeTokens(byId('done'))).toEqual([]);
    expect(Object.keys(NODE_OUTCOMES)).toHaveLength(13);
  });

  it('tags R2 constructs with their feature (S06-DR-021)', () => {
    const quorum = NodeSchema.parse({
      ...base('vote', 'approval'),
      approverRole: 'qa',
      mode: 'quorum',
      quorum: 2,
      timeout: { after: 'P1D' },
    });
    expect(gatedNodeConstructs([...parsed, quorum])).toEqual([
      { pointer: '/steps/7', construct: 'wait', feature: 'pdl.timers' },
      { pointer: '/steps/10', construct: 'subprocedure', feature: 'pdl.subprocedures' },
      { pointer: '/steps/11', construct: 'compensation', feature: 'pdl.compensation' },
      { pointer: '/steps/13/timeout', construct: 'approval.timeout', feature: 'pdl.timers' },
      {
        pointer: '/steps/13/mode',
        construct: 'approval.mode quorum',
        feature: 'pdl.quorumApprovals',
      },
    ]);
  });
});

describe('transitions (§4.3)', () => {
  const edge = (extra: Record<string, unknown> = {}) => ({
    id: 'e1',
    from: 'a',
    to: 'b',
    ...extra,
  });

  it('accepts tokens, routes and guarded edges', () => {
    const list = [
      edge({ on: 'APPROVE' }),
      edge({ id: 'e2', on: 'route:ENHANCED', priority: 10 }),
      edge({ id: 'e3', when: 'inputs.qty > 10', label: 'Large' }),
      edge({ id: 'e4', default: true }),
    ];
    expect(issues(TransitionsSchema, list)).toEqual([]);
    expect(normalizeOn('route:ENHANCED')).toBe('ROUTE:ENHANCED');
    expect(normalizeOn('APPROVE')).toBe('APPROVE');
  });

  it.each([
    ['on and when', edge({ on: 'APPROVE', when: 'true' }), 'INVALID_TRANSITION /when'],
    ['default with when', edge({ default: true, when: 'true' }), 'INVALID_TRANSITION /when'],
    ['lowercase token', edge({ on: 'approve' }), 'INVALID_FIELD_TYPE /on'],
    ['priority', edge({ priority: 100_001 }), 'VALUE_OUT_OF_RANGE /priority'],
    ['loop (not in R1)', edge({ loop: { maxIterations: 3 } }), 'UNKNOWN_FIELD /loop'],
    ['missing to', { id: 'e1', from: 'a' }, 'REQUIRED_FIELD_MISSING /to'],
  ])('rejects %s', (_name, transition, expected) => {
    expect(issues(TransitionsSchema, [transition])).toEqual([expected.replace(' /', ' /0/')]);
  });

  it('keeps node and edge namespaces apart but rejects duplicates within one', () => {
    const steps = [base('start', 'start'), { ...base('done', 'end'), outcome: 'success' }];
    const transitions = [{ id: 'start', from: 'start', to: 'done' }];
    expect(issues(PdlDocumentSchema, fullDocument({ steps, transitions }))).toEqual([]);
    const twice = [...transitions, { id: 'start', from: 'start', to: 'done' }];
    expect(
      issues(PdlDocumentSchema, fullDocument({ steps: [...steps, steps[0]], transitions: twice })),
    ).toEqual(['DUPLICATE_IDENTIFIER /steps/2/id', 'DUPLICATE_IDENTIFIER /transitions/1/id']);
  });
});
