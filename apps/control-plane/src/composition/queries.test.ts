import type { CorrelationId, TenantId } from '@procedureos/contracts';
import { Registry } from 'prom-client';
import { describe, expect, it } from 'vitest';
import { queryTelemetry } from './queries.js';
import { registryRecorder } from '../kernel/metrics.js';

const correlationId = 'cor_01JF0000000000000000000003' as CorrelationId;
const tenantId = 'tnt_01JF0000000000000000000004' as TenantId;

describe('queryTelemetry (S02 design §8.1, §8.2)', () => {
  it('counts each query by result and code, times it, and logs refusals at info', async () => {
    const metrics = new Registry();
    const lines: { level: string; fields: object; event: string }[] = [];
    const log = (level: string) => (fields: object, event: string) => {
      lines.push({ level, fields, event });
    };
    const hooks = queryTelemetry(registryRecorder(metrics, { query: ['listRoles'] }), {
      debug: log('debug'),
      info: log('info'),
    });
    hooks.onCompleted?.({
      query: 'listRoles',
      result: 'SUCCEEDED',
      correlationId,
      tenantId,
      auditRows: 1,
      durationMs: 12,
    });
    hooks.onCompleted?.({
      query: 'unknown',
      result: 'REJECTED',
      correlationId,
      tenantId: null,
      auditRows: 0,
      durationMs: 1,
      code: 'NOT_FOUND',
    });

    const text = await metrics.metrics();
    expect(text).toContain('pos_query_total{query="listRoles",result="SUCCEEDED",code=""} 1');
    expect(text).toContain('pos_query_total{query="unknown",result="REJECTED",code="NOT_FOUND"} 1');
    expect(text).toContain('pos_query_duration_seconds_sum{query="listRoles"} 0.012');
    expect(lines).toEqual([
      {
        level: 'debug',
        fields: { query: 'listRoles', correlationId, durationMs: 12, result: 'SUCCEEDED' },
        event: 'query.served',
      },
      {
        level: 'info',
        fields: {
          query: 'unknown',
          correlationId,
          durationMs: 1,
          result: 'REJECTED',
          code: 'NOT_FOUND',
        },
        event: 'query.served',
      },
    ]);
  });
});
