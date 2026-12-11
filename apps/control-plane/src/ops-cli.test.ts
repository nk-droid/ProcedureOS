import { Buffer } from 'node:buffer';
import { DeadLetterItemView } from '@procedureos/contracts';
import type { DeadLetterFilter, PlatformDeadLetterOutcome } from '@procedureos/kernel';
import { describe, expect, it } from 'vitest';
import { EXIT, run } from './ops-cli.js';
import type { OpsConnect } from './ops-cli.js';

/** T02-035: `pos-ops dlq …` for platform dead-letter items (S02 design §4.8, S02-DR-094). */
const ENV = {
  POS_ENV: 'local',
  POS_INSTANCE_ID: 'vitest',
  TELEMETRY_PSEUDONYM_SALT: Buffer.alloc(32, 7).toString('base64'),
  DATABASE_URL_APP: 'postgres://pos_app@localhost:5432/procedureos',
  DATABASE_URL_KERNEL: 'postgres://pos_kernel@localhost:5432/procedureos',
};
const DLQ = 'dlq_01JF0000000000000000000000';
const COR = 'cor_01JF0000000000000000000001';
const REASON = 'Superseded by the nightly rebuild';

const ITEM = DeadLetterItemView.parse({
  id: DLQ,
  sourceKind: 'JOB',
  task: 'kernel.idempotency.purge',
  jobKey: 'cron:kernel.idempotency.purge',
  attempts: 3,
  firstFailedAt: '2026-12-01T09:00:00.000Z',
  lastFailedAt: '2026-12-01T09:05:00.000Z',
  lastErrorCode: 'TASK_TIMEOUT',
  lastErrorClass: 'TIMEOUT',
  errorFingerprint: `sha256:${'a'.repeat(64)}`,
  status: 'OPEN',
  replayCount: 0,
  correlationId: COR,
  dataOrigin: 'LIVE',
  revision: 1,
  createdAt: '2026-12-01T09:05:00.000Z',
  updatedAt: '2026-12-01T09:05:00.000Z',
});

const BEFORE = {
  id: DLQ,
  sourceKind: 'JOB',
  task: 'kernel.idempotency.purge',
  status: 'OPEN',
  revision: 1,
  correlationId: COR,
} as const;

type Call =
  | { op: 'list'; filter: DeadLetterFilter; limit: number }
  | { op: 'replay'; dlqId: string }
  | { op: 'discard'; dlqId: string; operator: string; reason: string };

/** Runs the CLI over in-memory ports that answer `outcome` and list `items`. */
async function ops(
  argv: string[],
  options: {
    outcome?: PlatformDeadLetterOutcome;
    items?: DeadLetterItemView[];
    env?: Record<string, string>;
    fail?: boolean;
  } = {},
) {
  const out: string[] = [];
  const err: string[] = [];
  const calls: Call[] = [];
  let connected = 0;
  let closed = 0;
  const outcome = options.outcome ?? { found: false };
  const answer = <T>(value: T) =>
    options.fail === true
      ? Promise.reject(new Error('connection refused'))
      : Promise.resolve(value);
  const connect: OpsConnect = () => {
    connected += 1;
    return {
      deadLetters: {
        list: (filter, limit) => {
          calls.push({ op: 'list', filter, limit });
          return answer(options.items ?? []);
        },
        replay: (dlqId) => {
          calls.push({ op: 'replay', dlqId });
          return answer(outcome);
        },
        discard: (dlqId, { operator, reason }) => {
          calls.push({ op: 'discard', dlqId, operator, reason });
          return answer(outcome);
        },
      },
      close: () => {
        closed += 1;
        return Promise.resolve();
      },
    };
  };
  const code = await run(
    argv,
    options.env ?? ENV,
    { out: (text) => out.push(text), err: (text) => err.push(text) },
    connect,
  );
  const lines = out
    .join('')
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  return { code, lines, stderr: err.join(''), calls, connected, closed };
}

describe('pos-ops usage', () => {
  it.each([
    ['no command', []],
    ['another group', ['flags', 'list', '--platform']],
    ['another dlq action', ['dlq', 'purge', '--platform']],
    ['an unknown option', ['dlq', 'list', '--platform', '--tenant', 'tnt_x']],
    ['an unknown status', ['dlq', 'list', '--platform', '--status', 'BROKEN']],
    ['an unknown source kind', ['dlq', 'list', '--platform', '--source-kind', 'CRON']],
    ['a malformed task', ['dlq', 'list', '--platform', '--task', 'Not A Task']],
    ['a zero limit', ['dlq', 'list', '--platform', '--limit', '0']],
    ['a limit over 500', ['dlq', 'list', '--platform', '--limit', '501']],
    ['a fractional limit', ['dlq', 'list', '--platform', '--limit', '2.5']],
    ['an item ID on list', ['dlq', 'list', DLQ, '--platform']],
    ['no item ID', ['dlq', 'replay', '--platform', '--operator', 'ana']],
    ['another ID kind', ['dlq', 'replay', COR, '--platform', '--operator', 'ana']],
    ['no operator', ['dlq', 'replay', DLQ, '--platform']],
    ['an operator with spaces', ['dlq', 'replay', DLQ, '--platform', '--operator', 'ana b']],
    [
      'a reason on replay',
      ['dlq', 'replay', DLQ, '--platform', '--operator', 'ana', '--reason', REASON],
    ],
    [
      'filters on replay',
      ['dlq', 'replay', DLQ, '--platform', '--operator', 'ana', '--limit', '5'],
    ],
    ['no reason', ['dlq', 'discard', DLQ, '--platform', '--operator', 'ana']],
    [
      'a short reason',
      ['dlq', 'discard', DLQ, '--platform', '--operator', 'ana', '--reason', 'too short'],
    ],
    ['an extra argument', ['dlq', 'replay', DLQ, DLQ, '--platform', '--operator', 'ana']],
  ])('refuses %s with exit 2 before connecting', async (_name, argv) => {
    const result = await ops(argv);
    expect(result.code).toBe(EXIT.usage);
    expect(result.stderr).toContain('usage: pos-ops dlq list --platform');
    expect(result.connected).toBe(0);
  });

  it('leaves tenant items to the admin API', async () => {
    const result = await ops(['dlq', 'replay', DLQ, '--operator', 'ana']);
    expect(result.code).toBe(EXIT.usage);
    expect(result.stderr).toContain('tenant items are handled through the admin API');
  });

  it('exits 78 on an invalid configuration', async () => {
    const result = await ops(['dlq', 'list', '--platform'], { env: { POS_ENV: 'local' } });
    expect(result.code).toBe(78);
    expect(result.stderr).toContain('TELEMETRY_PSEUDONYM_SALT');
    expect(result.connected).toBe(0);
  });
});

describe('pos-ops dlq list', () => {
  it('prints one ops.dlq.item line per platform item, 50 by default', async () => {
    const result = await ops(['dlq', 'list', '--platform'], { items: [ITEM] });
    expect(result.code).toBe(EXIT.ok);
    expect(result.calls).toEqual([{ op: 'list', filter: {}, limit: 50 }]);
    expect(result.lines).toEqual([
      expect.objectContaining({ event: 'ops.dlq.item', service: 'procedureos-ops', item: ITEM }),
    ]);
    expect(result.closed).toBe(1);
  });

  it('passes its filters and limit', async () => {
    const result = await ops([
      'dlq',
      'list',
      '--platform',
      '--status',
      'REPLAYING',
      '--source-kind',
      'JOB',
      '--task',
      'kernel.outbox.purge',
      '--limit',
      '500',
    ]);
    expect(result.code).toBe(EXIT.ok);
    expect(result.calls).toEqual([
      {
        op: 'list',
        filter: { status: 'REPLAYING', sourceKind: 'JOB', task: 'kernel.outbox.purge' },
        limit: 500,
      },
    ]);
    expect(result.lines).toEqual([]);
  });

  it('exits 1 when the database fails, and still closes it', async () => {
    const result = await ops(['dlq', 'list', '--platform'], { fail: true });
    expect(result.code).toBe(EXIT.failure);
    expect(result.stderr).toContain('connection refused');
    expect(result.closed).toBe(1);
  });
});

describe('pos-ops dlq replay', () => {
  const argv = ['dlq', 'replay', DLQ, '--platform', '--operator', 'oncall-ana'];

  it('logs the change as ops.action, the platform item’s audit record', async () => {
    const result = await ops(argv, {
      outcome: {
        found: true,
        before: BEFORE,
        result: {
          ok: true,
          dlqId: DLQ,
          status: 'REPLAYING',
          revision: 2,
          jobKey: `replay:${DLQ}:1`,
        },
      },
    });
    expect(result.code).toBe(EXIT.ok);
    expect(result.calls).toEqual([{ op: 'replay', dlqId: DLQ }]);
    expect(result.lines).toEqual([
      expect.objectContaining({
        event: 'ops.action',
        action: 'kernel.dlq.replay',
        principalRef: 'ops:oncall-ana',
        dlqId: DLQ,
        sourceKind: 'JOB',
        task: 'kernel.idempotency.purge',
        correlationId: COR,
        before: { status: 'OPEN', revision: 1 },
        after: { status: 'REPLAYING', revision: 2 },
        jobKey: `replay:${DLQ}:1`,
      }),
    ]);
    expect(result.closed).toBe(1);
  });

  it('exits 3 when there is no such platform item', async () => {
    const result = await ops(argv, { outcome: { found: false } });
    expect(result.code).toBe(EXIT.notFound);
    expect(result.stderr).toContain(`${DLQ} is not a platform dead-letter item`);
    expect(result.lines).toEqual([]);
  });

  it('exits 4 with the reason when the item cannot be replayed', async () => {
    const result = await ops(argv, {
      outcome: { found: true, before: BEFORE, result: { ok: false, reason: 'DLQ_NOT_OPEN' } },
    });
    expect(result.code).toBe(EXIT.refused);
    expect(result.stderr).toContain('was not changed: DLQ_NOT_OPEN');
    expect(result.lines).toEqual([]);
  });
});

describe('pos-ops dlq discard', () => {
  it('passes the operator and reason, and logs the change without the reason', async () => {
    const result = await ops(
      ['dlq', 'discard', DLQ, '--platform', '--operator', 'oncall-ana', '--reason', REASON],
      {
        outcome: {
          found: true,
          before: BEFORE,
          result: { ok: true, dlqId: DLQ, status: 'DISCARDED', revision: 2 },
        },
      },
    );
    expect(result.code).toBe(EXIT.ok);
    expect(result.calls).toEqual([
      { op: 'discard', dlqId: DLQ, operator: 'oncall-ana', reason: REASON },
    ]);
    expect(result.lines).toEqual([
      expect.objectContaining({
        event: 'ops.action',
        action: 'kernel.dlq.discard',
        principalRef: 'ops:oncall-ana',
        after: { status: 'DISCARDED', revision: 2 },
      }),
    ]);
    expect(result.lines[0]).not.toHaveProperty('jobKey');
    expect(JSON.stringify(result.lines)).not.toContain(REASON);
  });
});
