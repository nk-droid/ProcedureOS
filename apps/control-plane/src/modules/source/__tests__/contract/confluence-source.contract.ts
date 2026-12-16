import { decodeJsonBody, GatewayError } from '@procedureos/atlassian-gateway';
import type { TrustedContext } from '@procedureos/contracts';
import { expect, it } from 'vitest';
import type { ConfluenceSourcePort } from '../../ports/confluence-source.port.js';

/**
 * The `ConfluenceSourcePort` contract (T04-004). Each target (the offline fake, the gateway adapter
 * over recorded exchanges, and a live gateway under `POS_LIVE=1`) runs the same checks.
 */
export type ConfluenceSourceTarget = {
  readonly port: ConfluenceSourcePort;
  /** Requests that reached the network (or the fake's). */
  readonly io: () => number;
  readonly user: TrustedContext;
  readonly app: TrustedContext;
  readonly pageId: string;
  readonly missingPageId: string;
};

async function codeOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return 'ok';
  } catch (error) {
    return error instanceof GatewayError ? error.code : 'unknown';
  }
}

export function confluenceSourceContract(target: () => ConfluenceSourceTarget): void {
  it('refuses a body read for an APP principal before any I/O', async () => {
    const t = target();
    const before = t.io();
    expect(
      await codeOf(() =>
        t.port.getPageForImport(t.app, 'APP', t.pageId, { representation: 'ADF' }),
      ),
    ).toBe('FORBIDDEN');
    expect(
      await codeOf(() =>
        t.port.getPageForImport(t.user, 'APP', t.pageId, { representation: 'ADF' }),
      ),
    ).toBe('FORBIDDEN');
    expect(await codeOf(() => t.port.checkPageReadAccess(t.app, 'APP', t.pageId))).toBe(
      'FORBIDDEN',
    );
    expect(t.io()).toBe(before);
  });

  it('reads the page body as the user in both representations', async () => {
    const t = target();
    const adf = await t.port.getPageForImport(t.user, 'USER', t.pageId, { representation: 'ADF' });
    expect(adf).toMatchObject({
      pageId: t.pageId,
      representation: 'ADF',
      status: 'CURRENT',
      accessContext: 'INVOKING_USER',
    });
    expect(adf.version).toBeGreaterThanOrEqual(1);
    expect(adf.title.length).toBeGreaterThan(0);
    const decoded = decodeJsonBody(adf.body);
    expect(decoded.ok && (decoded.value as { type?: unknown }).type).toBe('doc');
    const storage = await t.port.getPageForImport(t.user, 'USER', t.pageId, {
      representation: 'STORAGE',
    });
    expect(storage.representation).toBe('STORAGE');
    expect(new TextDecoder().decode(storage.body)).toContain('<');
  });

  it('reads version metadata as the user or the app', async () => {
    const t = target();
    const asUser = await t.port.getPageVersionMetadata(t.user, 'USER', t.pageId);
    const asApp = await t.port.getPageVersionMetadata(t.app, 'APP', t.pageId);
    expect(asApp.version).toBe(asUser.version);
    expect(asUser).toMatchObject({ pageId: t.pageId, status: 'CURRENT' });
  });

  it('tells an existing page from a missing one', async () => {
    const t = target();
    expect(await t.port.checkPageReadAccess(t.user, 'USER', t.pageId)).toBe('ALLOWED');
    expect(await t.port.checkPageReadAccess(t.user, 'USER', t.missingPageId)).toBe('NOT_FOUND');
    expect(
      await codeOf(() =>
        t.port.getPageForImport(t.user, 'USER', t.missingPageId, { representation: 'ADF' }),
      ),
    ).toBe('NOT_FOUND');
  });
}
