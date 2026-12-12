import { sha256Canonical } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { TaskRegistry, defineTask } from '../jobs/define-task.js';
import type { DeadLetterItem } from '../jobs/define-task.js';
import {
  TEST_FORGE_EVENT_KIND,
  TEST_FORGE_EVENT_TASK,
  testForgeEventKind,
  testForgeEventTask,
} from '../testing/forge-events.js';
import {
  ForgeEventDefinitionError,
  ForgeEventExtractorError,
  ForgeEventRegistry,
  forgeConsumerKey,
  inboundDeadLetterItem,
  parseForgeEvent,
} from './forge-events.js';
import type { ForgeEventKind } from './forge-events.js';

/** T02-038: the Forge event kind registry (S02 design §5.11, S02-DR-095/096). */
const tasks = () => new TaskRegistry().register(testForgeEventTask()).seal();
const lifecycle = z.strictObject({ appVersion: z.string().max(20), eventId: z.string().max(64) });

const kindOf = (registry: ForgeEventRegistry, kind = TEST_FORGE_EVENT_KIND): ForgeEventKind => {
  const found = registry.get(kind);
  if (found === undefined) throw new Error(`${kind} is not registered`);
  return found;
};

describe('ForgeEventRegistry', () => {
  it('registers product kinds with defaults and lifecycle kinds on the LIFECYCLE surface', () => {
    const registry = new ForgeEventRegistry()
      .registerForgeEventKind(testForgeEventKind())
      .registerLifecycleKind({
        kind: 'lifecycle-installed',
        schema: lifecycle,
        dedupeKey: (p) => p.eventId,
        handle: () => Promise.resolve(),
      })
      .seal(tasks());

    expect(registry.sealed).toBe(true);
    expect(registry.kinds()).toEqual([TEST_FORGE_EVENT_KIND, 'lifecycle-installed']);
    expect(kindOf(registry)).toMatchObject({
      handling: 'PROCESSOR',
      consumerKey: 'forge:test-page-updated',
      processorTask: TEST_FORGE_EVENT_TASK,
      surfaces: ['PRODUCT_TRIGGER'],
    });
    expect(kindOf(registry, 'lifecycle-installed')).toMatchObject({
      handling: 'LIFECYCLE',
      surfaces: ['LIFECYCLE'],
    });
    expect(Object.isFrozen(kindOf(registry))).toBe(true);
    expect(registry.get('unknown')).toBeUndefined();
    expect(forgeConsumerKey('lifecycle-installed')).toBe('forge:lifecycle-installed');
  });

  it.each([
    ['an upper-case kind', { kind: 'Page-Updated' }],
    ['a kind with a dot', { kind: 'page.updated' }],
    ['a kind over 64 characters', { kind: `a${'-b'.repeat(32)}` }],
    ['a lifecycle kind', { kind: 'lifecycle-installed' }],
    ['a loose schema', { schema: z.object({ pageId: z.string().max(5) }) }],
    ['no processor task', { processorTask: '' }],
    ['no surfaces', { surfaces: [] }],
    ['an unknown surface', { surfaces: ['NOWHERE'] }],
    ['the LIFECYCLE surface', { surfaces: ['LIFECYCLE'] }],
    ['the WORKER surface', { surfaces: ['WORKER'] }],
    ['duplicate surfaces', { surfaces: ['PRODUCT_TRIGGER', 'PRODUCT_TRIGGER'] }],
  ])('refuses %s', (_label, overrides) => {
    const registry = new ForgeEventRegistry();
    expect(() =>
      registry.registerForgeEventKind({
        ...testForgeEventKind(),
        ...(overrides as Partial<ReturnType<typeof testForgeEventKind>>),
      }),
    ).toThrow(ForgeEventDefinitionError);
  });

  it('refuses a lifecycle kind without the prefix or a handler, and duplicates', () => {
    const registry = new ForgeEventRegistry().registerForgeEventKind(testForgeEventKind());
    const spec = { schema: lifecycle, dedupeKey: () => undefined, handle: () => Promise.resolve() };
    expect(() => registry.registerLifecycleKind({ ...spec, kind: 'installed' })).toThrow(
      /start with lifecycle-/,
    );
    expect(() =>
      registry.registerLifecycleKind({
        ...spec,
        kind: 'lifecycle-installed',
        handle: undefined as never,
      }),
    ).toThrow(/handle must be a function/);
    expect(() => registry.registerForgeEventKind(testForgeEventKind())).toThrow(
      /already registered/,
    );
  });

  it('checks processor tasks when sealed and refuses registration afterwards', () => {
    const platform = defineTask({
      key: 'test.platform-processor',
      payload: z.strictObject({ inboundId: z.string().max(40) }),
      scope: 'PLATFORM',
      handler: () => Promise.resolve(),
    });
    const other = defineTask({
      key: 'test.other-payload',
      payload: z.strictObject({ label: z.string().max(10) }),
      scope: 'TENANT',
      handler: () => Promise.resolve(),
    });
    const available = new TaskRegistry().register(platform).register(other).seal();
    const sealWith = (processorTask: string) => () =>
      new ForgeEventRegistry()
        .registerForgeEventKind(testForgeEventKind({ processorTask }))
        .seal(available);

    expect(sealWith('test.missing')).toThrow(/is not a registered task/);
    expect(sealWith(platform.key)).toThrow(/must be a TENANT task/);
    expect(sealWith(other.key)).toThrow(/must accept the ForgeEventJob payload/);

    const sealed = new ForgeEventRegistry().seal(available);
    expect(() => sealed.registerForgeEventKind(testForgeEventKind())).toThrow(/is sealed/);
  });
});

describe('parseForgeEvent (S02-DR-095)', () => {
  const registry = new ForgeEventRegistry()
    .registerForgeEventKind(testForgeEventKind())
    .seal(tasks());
  const kind = kindOf(registry);

  it('deduplicates by the platform delivery ID when the payload carries one', () => {
    const body = { deliveryId: 'dlv-1', pageId: '42', version: 3 };
    const parsed = parseForgeEvent(kind, body);
    expect(parsed).toEqual({
      ok: true,
      event: {
        kind,
        payload: body,
        dedupeKey: 'dlv-1',
        payloadHash: sha256Canonical(body),
        ordering: { key: 'test_page:42', revision: 3 },
      },
    });
  });

  it('deduplicates by the canonical payload hash without one (E-19)', () => {
    const one = parseForgeEvent(kind, { pageId: '42', version: 3 });
    const reordered = parseForgeEvent(kind, { version: 3, pageId: '42' });
    const next = parseForgeEvent(kind, { pageId: '42', version: 4 });
    if (!one.ok || !reordered.ok || !next.ok) throw new Error('expected valid payloads');
    expect(one.event.dedupeKey).toBe(sha256Canonical({ pageId: '42', version: 3 }));
    expect(reordered.event.dedupeKey).toBe(one.event.dedupeKey);
    expect(next.event.dedupeKey).not.toBe(one.event.dedupeKey);
  });

  it('records when the source says the event happened', () => {
    const parsed = parseForgeEvent(kind, {
      pageId: '42',
      version: 3,
      occurredAt: '2026-12-12T09:00:00.000Z',
    });
    expect(parsed).toMatchObject({
      ok: true,
      event: { sourceOccurredAt: '2026-12-12T09:00:00.000Z' },
    });
  });

  it('reports field errors by path and code, never values', () => {
    const parsed = parseForgeEvent(kind, {
      pageId: 'not-a-page-<script>',
      version: -1,
      tenantId: 'tnt_01JF0000000000000000000000',
    });
    expect(parsed).toEqual({
      ok: false,
      fieldErrors: [
        expect.objectContaining({ path: 'pageId', code: 'INVALID_FORMAT' }),
        expect.objectContaining({ path: 'version', code: 'TOO_SMALL' }),
        expect.objectContaining({ path: 'tenantId', code: 'UNRECOGNIZED_KEY' }),
      ],
    });
    expect(JSON.stringify(parsed)).not.toContain('<script>');
    expect(parseForgeEvent(kind, null)).toMatchObject({ ok: false });
    expect(parseForgeEvent(kind, [])).toMatchObject({ ok: false });
  });

  it('fails loudly when an extractor returns a value the ledger cannot hold', () => {
    const broken = (overrides: Parameters<typeof testForgeEventKind>[0]) =>
      kindOf(
        new ForgeEventRegistry()
          .registerForgeEventKind(testForgeEventKind(overrides))
          .seal(tasks()),
      );
    const body = { pageId: '42', version: 3 };
    expect(() => parseForgeEvent(broken({ dedupeKey: () => 'has space' }), body)).toThrow(
      ForgeEventExtractorError,
    );
    expect(() => parseForgeEvent(broken({ dedupeKey: () => 'x'.repeat(201) }), body)).toThrow(
      ForgeEventExtractorError,
    );
    expect(() =>
      parseForgeEvent(broken({ ordering: () => ({ key: '', revision: 1 }) }), body),
    ).toThrow(ForgeEventExtractorError);
    expect(() =>
      parseForgeEvent(broken({ ordering: () => ({ key: 'k', revision: 1.5 }) }), body),
    ).toThrow(ForgeEventExtractorError);
    expect(() => parseForgeEvent(broken({ occurredAt: () => 'yesterday' as never }), body)).toThrow(
      ForgeEventExtractorError,
    );
  });
});

describe('inboundDeadLetterItem', () => {
  const item: DeadLetterItem = {
    sourceKind: 'JOB',
    task: TEST_FORGE_EVENT_TASK,
    tenantId: 'tnt_01JF0000000000000000000001',
    jobKey: 'inbound:x',
    payload: { inboundId: 'ibe_01JF0000000000000000000003' },
    attempts: 3,
    firstFailedAt: '2026-12-12T09:00:00.000Z' as DeadLetterItem['firstFailedAt'],
    lastFailedAt: '2026-12-12T09:05:00.000Z' as DeadLetterItem['lastFailedAt'],
    lastErrorCode: 'INTERNAL_ERROR',
    lastErrorClass: 'TRANSIENT',
    errorFingerprint: `sha256:${'0'.repeat(64)}`,
    correlationId: 'cor_01JF0000000000000000000002',
    causationId: null,
  };

  it('names the ledger row of a processor job', async () => {
    await expect(inboundDeadLetterItem(undefined as never, item)).resolves.toEqual({
      ...item,
      sourceKind: 'INBOUND_EVENT',
      inboundEventId: 'ibe_01JF0000000000000000000003',
    });
  });

  it('leaves other jobs as they are', async () => {
    const other = { ...item, payload: { label: 'x' } };
    await expect(inboundDeadLetterItem(undefined as never, other)).resolves.toBe(other);
  });
});
