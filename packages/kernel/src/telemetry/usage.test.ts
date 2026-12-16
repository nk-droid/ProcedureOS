import type { CorrelationId, TenantId } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import type { JobAttempt } from '../jobs/task-wrapper.js';
import type { PublishedBatch, PublishedEvent } from '../outbox/publisher.js';
import type { CommandSummary } from '../pipeline/command-bus.js';
import type { QuerySummary } from '../query/query-bus.js';
import { FixedClock } from '../testing/clock.js';
import { UsageMeter } from '../usage/meter.js';
import { BASE_LOG_FIELDS, KERNEL_LOG_FIELDS } from './fields.js';
import {
  logTenantUsage,
  meteredCommandHooks,
  meteredJobHooks,
  meteredOutboxHooks,
  meteredQueryHooks,
} from './usage.js';
import type { TenantUsageFields } from './usage.js';

const TENANT = 'tnt_01JF0000000000000000000001' as TenantId;
const OTHER = 'tnt_01JF0000000000000000000002' as TenantId;
const correlationId = 'cor_01JF0000000000000000000003' as CorrelationId;

function meter() {
  const clock = new FixedClock('2026-12-11T09:00:00.000Z');
  const lines: { fields: TenantUsageFields; msg: string }[] = [];
  const usage = new UsageMeter({
    clock,
    onFlush: logTenantUsage({ info: (fields, msg) => lines.push({ fields, msg }) }),
  });
  return { clock, usage, lines };
}

const command = (overrides: Partial<CommandSummary>): CommandSummary => ({
  command: 'createProcedure',
  result: 'SUCCEEDED',
  correlationId,
  tenantId: TENANT,
  auditRows: 2,
  durationMs: 5,
  ...overrides,
});

const query = (overrides: Partial<QuerySummary>): QuerySummary => ({
  query: 'getProcedure',
  result: 'SUCCEEDED',
  correlationId,
  tenantId: TENANT,
  auditRows: 0,
  durationMs: 2,
  ...overrides,
});

const attempt = (tenantId: TenantId | null): JobAttempt => ({
  task: 'runs.timer',
  jobId: '42',
  jobKey: 'timer:tmr_1',
  queue: null,
  tenantId,
  correlationId,
  attempt: 1,
  maxAttempts: 10,
  pickupDelayMs: 5,
});

describe('tenant usage (S02-DR-126)', () => {
  it('counts commands, queries, jobs, audit rows and events per tenant, one line each', () => {
    const { clock, usage, lines } = meter();
    const seen: unknown[] = [];

    const commands = meteredCommandHooks({ onCompleted: (s) => seen.push(s) }, usage);
    commands.onCompleted?.(command({}));
    commands.onCompleted?.(command({ result: 'REPLAYED', auditRows: 0 }));
    commands.onCompleted?.(command({ result: 'REJECTED', auditRows: 1, tenantId: OTHER }));

    const queries = meteredQueryHooks({ onCompleted: (s) => seen.push(s) }, usage);
    queries.onCompleted?.(query({ auditRows: 1 }));
    queries.onCompleted?.(query({ result: 'REJECTED', code: 'FORBIDDEN' }));
    // An unbound installation's OPTIONAL query belongs to no tenant.
    queries.onCompleted?.(query({ tenantId: null }));

    const jobs = meteredJobHooks({ onAttemptStarted: (a: JobAttempt) => seen.push(a) }, usage);
    jobs.onAttemptStarted(attempt(TENANT));
    jobs.onAttemptStarted(attempt(null));

    const event: PublishedEvent = {
      eventId: 'obx_01JF0000000000000000000004',
      eventType: 'ProcedureCreated',
      tenantId: OTHER,
      jobs: 1,
      lagMs: 4,
    };
    const batch: PublishedBatch = {
      selected: 2,
      published: [event, event],
      failures: [],
      durationMs: 3,
      isolated: false,
    };
    meteredOutboxHooks({ onBatch: (b) => seen.push(b) }, usage).onBatch?.(batch);
    usage.record(TENANT, 'bytesIn', 512);
    // The wrapped hooks still ran, every time.
    expect(seen).toHaveLength(9);

    clock.advance(60_000);
    usage.flush();
    expect(lines).toEqual([
      {
        msg: 'tenant.usage',
        fields: {
          tenantId: TENANT,
          from: '2026-12-11T09:00:00.000Z',
          to: '2026-12-11T09:01:00.000Z',
          commands: 2,
          queries: 2,
          jobs: 1,
          auditRows: 3,
          outboxEvents: 0,
          bytesIn: 512,
        },
      },
      {
        msg: 'tenant.usage',
        fields: {
          tenantId: OTHER,
          from: '2026-12-11T09:00:00.000Z',
          to: '2026-12-11T09:01:00.000Z',
          commands: 1,
          queries: 0,
          jobs: 0,
          auditRows: 1,
          outboxEvents: 2,
          bytesIn: 0,
        },
      },
    ]);
  });

  it('logs only fields of the kernel allow-list', () => {
    const { usage, lines } = meter();
    usage.record(TENANT, 'commands');
    usage.flush();
    const allowed = new Set<string>([...BASE_LOG_FIELDS, ...Object.keys(KERNEL_LOG_FIELDS)]);
    const fields = Object.keys(lines[0]?.fields ?? {});
    expect(fields.length).toBe(9);
    expect(fields.filter((field) => !allowed.has(field))).toEqual([]);
  });
});
