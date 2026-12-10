import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { EVENT_CATALOG, EventRegistryError, buildEventRegistry } from '../src/event-registry.js';
import { defineEvent } from '../src/events.js';
import type { SpecId } from '../src/events.js';

const FIXTURE = new URL('./fixtures/s00-event-catalog.txt', import.meta.url);

/** Independent parse of the vendored S00 §11 and §19.7 tables: event type → producer. */
function parseCatalog(text: string): Record<string, string> {
  const [section11 = '', section197 = ''] = text.split('## §19.7');
  const catalog: Record<string, string> = {};
  const names = (cell: string) => [...cell.matchAll(/`([A-Z][A-Za-z0-9]+)`/g)].map((m) => m[1]!);
  for (const line of section11.split('\n').filter((l) => l.startsWith('| `'))) {
    const [events = '', producer = ''] = line.slice(1).split('|');
    for (const name of names(events)) catalog[name] ??= producer.trim();
  }
  for (const line of section197.split('\n')) {
    const match = /^\| (S\d\d) \| (.*) \|$/.exec(line.trim());
    if (match) for (const name of names(match[2]!)) catalog[name] ??= match[1]!;
  }
  return catalog;
}

function event(type: string, producer: SpecId, schemaVersion = 1) {
  return defineEvent({ type, schemaVersion, producer, data: z.strictObject({ n: z.number() }) });
}

describe('EVENT_CATALOG', () => {
  it('matches the S00 §11 and §19.7 tables', () => {
    const expected = parseCatalog(readFileSync(FIXTURE, 'utf8'));
    expect(Object.keys(expected)).toHaveLength(98);
    expect(EVENT_CATALOG).toEqual(expected);
  });
});

describe('buildEventRegistry', () => {
  it('indexes definitions by type@schemaVersion', () => {
    const registry = buildEventRegistry([
      event('TenantInstalled', 'S03'),
      event('TenantInstalled', 'S03', 2),
      event('CommandRejected', 'S02'),
    ]);
    expect([...registry.keys()]).toEqual([
      'TenantInstalled@1',
      'TenantInstalled@2',
      'CommandRejected@1',
    ]);
  });

  it.each([
    [
      'a duplicate type@version',
      [event('TenantInstalled', 'S03'), event('TenantInstalled', 'S03')],
      'TenantInstalled@1 is defined twice',
    ],
    [
      'an unlisted type',
      [event('TenantRenamed', 'S03')],
      'TenantRenamed is not in the S00 event catalog',
    ],
    [
      'the wrong producer',
      [event('CommandRejected', 'S10')],
      'CommandRejected is produced by S02, not S10',
    ],
  ])('rejects %s', (_label, definitions, problem) => {
    expect(() => buildEventRegistry(definitions)).toThrow(EventRegistryError);
    expect(() => buildEventRegistry(definitions)).toThrow(problem);
  });
});
