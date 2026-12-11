import type {
  AuditEventView,
  AuditFilter,
  AuditPage,
  AuditReader,
  ContinuationRef,
  CorrelationId,
  PageRequest,
  PrefixedId,
  Tx,
} from '@procedureos/contracts';
import { CommandRegistry, defineCommand } from '@procedureos/kernel';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { MAX_CONTINUATION_PAGES, ContinuationSource } from './continuations.js';

const TX = {} as Tx;
const CORRELATION = 'cor_01JF0000000000000000000004' as CorrelationId;
const audId = (n: number) => `aud_01JF${String(n).padStart(22, '0')}` as PrefixedId<'aud'>;

const event = (n: number, command: string | null = 'approveMigration'): AuditEventView =>
  ({ id: audId(n), command }) as AuditEventView;

/** An audit reader serving `events` in pages of `size`, recording each call. */
function reader(events: readonly AuditEventView[], size = 2) {
  const calls: { filter: AuditFilter; page: PageRequest | undefined }[] = [];
  const audit: Pick<AuditReader, 'query'> = {
    query: (_tx, filter, page) => {
      calls.push({ filter, page });
      const start = page?.cursor === undefined ? 0 : Number(page.cursor);
      const items = events.slice(start, start + size);
      const next = start + size;
      const result: AuditPage = {
        items,
        ...(next < events.length ? { nextCursor: String(next) } : {}),
        coverage: { archivedBefore: null },
      };
      return Promise.resolve(result);
    },
  };
  return { audit, calls };
}

const commands = new CommandRegistry()
  .register(
    defineCommand({
      name: 'approveMigration',
      payload: z.object({}).strict(),
      result: z.object({}),
      permission: 'migration.approve',
      handler: () => Promise.reject(new Error('not run')),
    }),
  )
  .seal();

const ref = (auditEventId: PrefixedId<'aud'>): ContinuationRef => ({
  command: 'applyMigration',
  auditEventId,
  correlationId: CORRELATION,
});

describe('ContinuationSource', () => {
  it("finds the event among the correlation's commands, with its command's permission", async () => {
    const { audit, calls } = reader([event(1, 'other'), event(2), event(3)]);
    const evidence = await new ContinuationSource({ audit, commands }).evidence(TX, ref(audId(3)));
    expect(evidence.origin?.id).toBe(audId(3));
    expect(evidence.originPermission).toBe('migration.approve');
    expect(calls.map((c) => c.filter)).toEqual([
      { correlationId: CORRELATION, kinds: ['COMMAND'] },
      { correlationId: CORRELATION, kinds: ['COMMAND'] },
    ]);
    expect(calls.map((c) => c.page)).toEqual([{ limit: 200 }, { limit: 200, cursor: '2' }]);
  });

  it('names no permission for a command the registry does not hold', async () => {
    const { audit } = reader([event(1, 'retiredCommand'), event(2, null)]);
    const source = new ContinuationSource({ audit, commands });
    expect(await source.evidence(TX, ref(audId(1)))).toMatchObject({ originPermission: null });
    expect(await source.evidence(TX, ref(audId(2)))).toMatchObject({ originPermission: null });
  });

  it(`reports no origin when absent, reading at most ${String(MAX_CONTINUATION_PAGES)} pages`, async () => {
    const short = reader([event(1)]);
    expect(
      await new ContinuationSource({ audit: short.audit, commands }).evidence(TX, ref(audId(9))),
    ).toEqual({ ref: ref(audId(9)), origin: null, originPermission: null });
    expect(short.calls).toHaveLength(1);

    const long = reader(
      Array.from({ length: 40 }, (_, i) => event(i + 1)),
      2,
    );
    const far = await new ContinuationSource({ audit: long.audit, commands }).evidence(
      TX,
      ref(audId(40)),
    );
    expect(far.origin).toBeNull();
    expect(long.calls).toHaveLength(MAX_CONTINUATION_PAGES);
  });
});
