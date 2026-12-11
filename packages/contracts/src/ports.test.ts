import { describe, expectTypeOf, it } from 'vitest';
import type { PrefixedId } from './ids.js';
import type { AuditEventInput, AuditEventView, AuditPage } from './audit.js';
import type { Page } from './envelopes.js';
import type {
  AggregateLock,
  AuditReader,
  AuditWriter,
  Clock,
  IdGenerator,
  JobScheduler,
  JobSpec,
  OutboxWriter,
  Tx,
} from './ports.js';
import type { Instant } from './time.js';

describe('kernel ports', () => {
  it('returns the assigned event id from the outbox writer', () => {
    expectTypeOf<Awaited<ReturnType<OutboxWriter['enqueue']>>>().toEqualTypeOf<PrefixedId<'obx'>>();
  });

  it('keeps transactions opaque', () => {
    expectTypeOf<{ query: () => void }>().not.toExtend<Tx>();
    expectTypeOf<keyof Tx>().not.toBeString();
  });

  it('returns branded instants from the clock', () => {
    expectTypeOf<ReturnType<Clock['now']>>().toEqualTypeOf<Instant>();
  });

  it('types generated ids by prefix', () => {
    // Type-level only: the body is checked by tsc and never executed.
    const check = (ids: IdGenerator, at: Instant): void => {
      expectTypeOf(ids.next('tnt')).toEqualTypeOf<PrefixedId<'tnt'>>();
      expectTypeOf(ids.nextAt('cor', at)).toEqualTypeOf<PrefixedId<'cor'>>();
      // @ts-expect-error unknown prefixes are rejected
      ids.next('nope');
    };
    expectTypeOf(check).toBeFunction();
  });

  it('locks aggregates inside a kernel transaction only', () => {
    expectTypeOf<Parameters<AggregateLock['lock']>>().toEqualTypeOf<[tx: Tx, id: string]>();
    expectTypeOf<Awaited<ReturnType<AggregateLock['lock']>>>().toEqualTypeOf<{
      readonly revision: number;
    } | null>();
  });

  it('keeps COMMAND and REJECTION audit rows kernel-only', () => {
    expectTypeOf<AuditEventInput['kind']>().toEqualTypeOf<
      'TRANSITION' | 'SYSTEM' | 'ADMIN' | 'READ' | 'SECURITY'
    >();
    expectTypeOf<ReturnType<AuditWriter['append']>>().toEqualTypeOf<Promise<PrefixedId<'aud'>>>();
  });

  it('schedules and cancels jobs inside a kernel transaction', () => {
    expectTypeOf<Parameters<JobScheduler['schedule']>>().toEqualTypeOf<[tx: Tx, job: JobSpec]>();
    expectTypeOf<ReturnType<JobScheduler['cancel']>>().toEqualTypeOf<Promise<boolean>>();
    expectTypeOf<JobSpec<{ id: string }>['payload']>().toEqualTypeOf<{ id: string }>();
  });

  it('reads audit pages inside a kernel transaction, with coverage', () => {
    type Method = AuditReader['byAggregate' | 'byCorrelation' | 'byExecution' | 'query'];
    expectTypeOf<Parameters<Method>[0]>().toEqualTypeOf<Tx>();
    expectTypeOf<Awaited<ReturnType<Method>>>().toEqualTypeOf<AuditPage>();
    expectTypeOf<AuditPage>().toExtend<Page<AuditEventView>>();
    expectTypeOf<Parameters<AuditReader['byExecution']>[1]>().toEqualTypeOf<PrefixedId<'run'>>();
  });
});
