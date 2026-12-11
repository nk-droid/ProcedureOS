import { describe, expect, it } from 'vitest';
import type { Instant, TenantId } from '@procedureos/contracts';
import { auditReadSql } from './reader.js';

const tenant = 'tnt_01JF0000000000000000000001' as TenantId;

describe('auditReadSql', () => {
  it('reads the tenant in (occurred_at, seq) order with page size plus one', () => {
    const { text, params } = auditReadSql(tenant, {}, null, 51);
    expect(text).toMatch(/ FROM kernel\.audit_events WHERE tenant_id = \$1 ORDER BY /);
    expect(text).toMatch(/ORDER BY "occurred_at" ASC, "seq" ASC LIMIT \$2$/);
    expect(params).toEqual([tenant, 51]);
  });

  it('numbers filter parameters in order and keeps one-value lists as equalities', () => {
    const { text, params } = auditReadSql(
      tenant,
      {
        aggregate: { type: 'run', id: 'run-1' },
        principalRef: 'acc-1',
        actions: ['a.b'],
        kinds: ['COMMAND', 'REJECTION'],
        occurredFrom: '2026-12-01T00:00:00.000Z' as Instant,
        subject: { type: 'decision', id: 'dec-1' },
      },
      null,
      3,
    );
    expect(text).toContain(
      'WHERE tenant_id = $1 AND aggregate_type = $2 AND aggregate_id = $3 AND principal_ref = $4 ' +
        'AND action = $5 AND kind = ANY($6::text[]) AND occurred_at >= $7::timestamptz ' +
        'AND subject_refs @> $8::jsonb ORDER BY',
    );
    expect(params).toEqual([
      tenant,
      'run',
      'run-1',
      'acc-1',
      'a.b',
      ['COMMAND', 'REJECTION'],
      '2026-12-01T00:00:00.000Z',
      '[{"type":"decision","id":"dec-1"}]',
      3,
    ]);
  });

  it('resumes after a cursor key and repeats its instant as a pruning bound', () => {
    const { text, params } = auditReadSql(
      tenant,
      { correlationId: 'cor_01JF0000000000000000000002' },
      ['2026-12-01T00:00:00.000100Z', '42'],
      11,
    );
    expect(text).toContain(
      'correlation_id = $2 AND occurred_at >= $3::timestamptz AND ("occurred_at", "seq") > ($3, $4) ',
    );
    expect(params).toEqual([
      tenant,
      'cor_01JF0000000000000000000002',
      '2026-12-01T00:00:00.000100Z',
      '42',
      11,
    ]);
  });
});
