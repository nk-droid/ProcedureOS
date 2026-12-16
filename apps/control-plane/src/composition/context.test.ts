import { DomainRejection, UlidGenerator } from '@procedureos/kernel';
import { FixedClock, trustedContext } from '@procedureos/kernel/testing';
import { describe, expect, it } from 'vitest';
import { CONTEXT_EVENT_REGISTRY, composeContext } from './context.js';

/** T05-019: the context services compose over one writer; the resolver checks the principal first. */
describe('composeContext', () => {
  it('wires the catalog, registry, subject resolution and resolver', async () => {
    let opened = 0;
    const composed = composeContext({
      db: {
        withTenantTx: () => {
          opened += 1;
          return Promise.reject(new Error('no database in this test'));
        },
      },
      clock: new FixedClock('2026-12-16T10:00:00.000Z'),
      ids: new UlidGenerator(),
      audit: { append: () => Promise.reject(new Error('unused')) },
    });
    expect(composed.registry.getAdapterCapabilities()).toEqual([]);
    expect([...CONTEXT_EVENT_REGISTRY.values()].map((d) => d.type)).toContain(
      'ContextSnapshotRecorded',
    );
    const error: unknown = await composed.resolver
      .resolve(trustedContext({ principal: { type: 'APP', reason: 'LIFECYCLE' } }), {
        contractRef: 'context-contract:example@1.0.0',
        scope: { kind: 'GENERIC', dimensions: [], discoveryAnchors: [] },
        checkpoint: 'RUN_START',
      })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DomainRejection);
    expect(opened).toBe(0);
  });
});
