import {
  createConfluenceClient,
  createGatewayCore,
  GatewayError,
} from '@procedureos/atlassian-gateway';
import type { GatewayCall } from '@procedureos/atlassian-gateway';
import {
  confluenceFixtures,
  contextFor,
  FakeAtlassianTransport,
  ManualTime,
  PRINCIPALS,
  SYNTHETIC_EXCHANGES,
  SYNTHETIC_SITE,
} from '@procedureos/atlassian-gateway/testing';
import type { Instant } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { GatewayConfluenceSource } from '../../adapters/confluence-source.adapter.js';
import type { SourceImportCall } from '../../adapters/confluence-source.adapter.js';
import { FakeConfluenceSource } from '../fakes/fake-confluence.js';
import { confluenceSourceContract } from './confluence-source.contract.js';

/** T04-004: the fake and the gateway adapter pass the same `ConfluenceSourcePort` contract. */

const user = contextFor(PRINCIPALS.USER);
const app = contextFor(PRINCIPALS.APP);
const { pageId, missingPageId } = SYNTHETIC_SITE.confluence;
const editedAt = '2026-12-09T10:00:00.000Z' as Instant;

const fakePage = {
  pageId,
  spaceId: '98309',
  title: 'QS-7.1 Torque wrench calibration',
  status: 'CURRENT' as const,
  versions: [
    {
      version: 3,
      editedAt,
      adf: confluenceFixtures.ADF_VALUE,
      storage: confluenceFixtures.STORAGE_VALUE,
    },
  ],
};

function fakeTarget() {
  const port = new FakeConfluenceSource([fakePage]);
  return { port, io: () => port.calls.length, user, app, pageId, missingPageId };
}

function gatewayTarget() {
  const time = new ManualTime();
  const transport = new FakeAtlassianTransport(SYNTHETIC_EXCHANGES);
  let sent = 0;
  const core = createGatewayCore({
    transport: {
      kind: transport.kind,
      send(request, options) {
        sent += 1;
        return transport.send(request, options);
      },
    },
    clock: time,
    scheduler: time,
    random: () => 0.5,
  });
  const port = new GatewayConfluenceSource({
    forImport: (call: SourceImportCall) => createConfluenceClient(core, call),
    forMetadata: (call: GatewayCall) => createConfluenceClient(core, call),
  });
  return { port, io: () => sent, user, app, pageId, missingPageId };
}

describe('FakeConfluenceSource', () => {
  confluenceSourceContract(fakeTarget);

  it('programs versions, statuses, access and failures', async () => {
    const port = new FakeConfluenceSource([fakePage]);
    port.failNext(pageId, new GatewayError('RATE_LIMITED', { retryAfterSeconds: 7 }));
    await expect(port.getPageVersionMetadata(app, 'APP', pageId)).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      retryAfterSeconds: 7,
    });
    port.setPage({
      ...fakePage,
      versions: [
        ...fakePage.versions,
        { version: 4, editedAt, adf: '{"type":"doc","content":[]}' },
      ],
    });
    expect((await port.getPageVersionMetadata(app, 'APP', pageId)).version).toBe(4);
    await expect(
      port.getPageForImport(user, 'USER', pageId, { representation: 'STORAGE', version: 4 }),
    ).rejects.toMatchObject({ code: 'SOURCE_UNAVAILABLE' });
    port.setPage({ ...fakePage, readable: false });
    expect(await port.checkPageReadAccess(user, 'USER', pageId)).toBe('DENIED');
    expect((await port.getPageVersionMetadata(app, 'APP', pageId)).version).toBe(3);
    port.setPage({ ...fakePage, status: 'TRASHED' });
    await expect(
      port.getPageForImport(user, 'USER', pageId, { representation: 'ADF' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('GatewayConfluenceSource over recorded exchanges', () => {
  confluenceSourceContract(gatewayTarget);

  it('returns the body bytes as Confluence sent them and the gateway retrieval time', async () => {
    const { port } = gatewayTarget();
    const page = await port.getPageForImport(user, 'USER', pageId, { representation: 'STORAGE' });
    expect(new TextDecoder().decode(page.body)).toBe(confluenceFixtures.STORAGE_VALUE);
    expect(page.retrievedAt).toBe('2026-12-10T12:00:00.000Z');
  });
});
