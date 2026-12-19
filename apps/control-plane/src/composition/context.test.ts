import type { JiraClient } from '@procedureos/atlassian-gateway';
import type { CanonicalKey } from '@procedureos/contracts';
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
    // Without Jira nobody's access can be checked.
    expect(composed.viewer).toBeNull();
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

  it("checks the viewer's own access over the same Jira clients", async () => {
    const ctx = trustedContext({ principal: { type: 'USER', accountId: 'acc-1' } });
    const client = {
      getMyPermissions: (q: { projectId: string }) =>
        Promise.resolve({ granted: { BROWSE_PROJECTS: q.projectId === '10001' } }),
      getIssue: () =>
        Promise.resolve({
          issue: {
            id: '10204',
            key: 'NCR-204',
            projectId: '10001',
            updatedAt: '2026-12-16T09:00:00.000Z',
            fields: { summary: 'Open finding' },
            customFields: {},
          },
        }),
    };
    const { viewer } = composeContext({
      db: { withTenantTx: () => Promise.reject(new Error('no database in this test')) },
      clock: new FixedClock('2026-12-16T10:00:00.000Z'),
      ids: new UlidGenerator(),
      audit: { append: () => Promise.reject(new Error('unused')) },
      jira: { clients: () => client as unknown as JiraClient, context: () => ctx },
    });
    expect(
      await viewer?.sources(ctx, [
        { sourceKey: 'mine', projectIds: ['10001'] },
        { sourceKey: 'other', projectIds: ['10002'] },
      ]),
    ).toEqual({ mine: 'VISIBLE', other: 'HIDDEN' });
    expect(await viewer?.objects(ctx, ['jira:issue:10204' as CanonicalKey])).toEqual({
      'jira:issue:10204': { visibility: 'VISIBLE', displayKey: 'NCR-204', title: 'Open finding' },
    });
  });
});
