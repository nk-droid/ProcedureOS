import { GatewayError } from '@procedureos/atlassian-gateway';
import type { Clock, Instant, TrustedContext } from '@procedureos/contracts';
import type { ConfluenceSourcePort } from '../../source/index.js';
import { SAMPLE_CONTENT } from './sample-content.generated.js';

/*
 * The sample workspace's Confluence (judge path A1): SOP-SQ-001 from the S19 fixtures as one page
 * with two versions, v1.0 (page version 1) and v1.1 (page version 2). Version 2 is current only
 * once `publishSampleSopRevision` says so, so the judge can import it and see the drift.
 * SYNTHETIC — Northstar demo.
 */

export const SAMPLE_SOP_PAGE_ID = '163842';
const SPACE_ID = '98305';
const TITLE = 'SOP-SQ-001 Supplier Qualification (sample)';
const EDITED_AT: Readonly<Record<1 | 2, Instant>> = {
  1: '2026-12-01T09:00:00.000Z' as Instant,
  2: '2026-12-17T09:00:00.000Z' as Instant,
};

type PageContent = Awaited<ReturnType<ConfluenceSourcePort['getPageForImport']>>;
type Mode = Parameters<ConfluenceSourcePort['getPageForImport']>[1];

export type SampleConfluenceOptions = {
  readonly clock: Clock;
  /** The sample tenant's current SOP page version (`sample_workspace_state`). */
  readonly pageVersion: (ctx: TrustedContext) => Promise<1 | 2>;
};

const refuse = () => new GatewayError('FORBIDDEN', { detail: { policyReason: 'PRINCIPAL_MODE' } });

/** Bodies as the persona only, as for a live page (S04-DR-003). */
function requirePersona(ctx: TrustedContext, as: Mode): void {
  if (as !== 'USER' || ctx.principal.type !== 'USER' || ctx.workspace !== 'SAMPLE') throw refuse();
}

/** An access check also for an agent acting for the persona, as the gateway's policy allows. */
function requireReader(ctx: TrustedContext, as: Mode): void {
  if (ctx.principal.type !== 'AGENT_ON_BEHALF_OF_USER') requirePersona(ctx, as);
  else if (as !== 'USER' || ctx.workspace !== 'SAMPLE') throw refuse();
}

/** The fixture behind `ConfluenceSourcePort` for sample contexts. */
export function sampleConfluenceSource(options: SampleConfluenceOptions): ConfluenceSourcePort {
  const meta = (version: 1 | 2) => ({
    pageId: SAMPLE_SOP_PAGE_ID,
    spaceId: SPACE_ID,
    version,
    editedAt: EDITED_AT[version],
    status: 'CURRENT' as const,
    minorEdit: false,
  });
  const page = async (ctx: TrustedContext, pageId: string, version?: number) => {
    if (pageId !== SAMPLE_SOP_PAGE_ID) throw new GatewayError('NOT_FOUND');
    const current = await options.pageVersion(ctx);
    if (version !== undefined && (version < 1 || version > current)) {
      throw new GatewayError('NOT_FOUND');
    }
    return version === 2 || (version === undefined && current === 2) ? 2 : 1;
  };
  return {
    async getPageForImport(ctx, as, pageId, request) {
      requirePersona(ctx, as);
      const version = await page(ctx, pageId, request.version);
      const body = version === 1 ? SAMPLE_CONTENT.sopStorage.v1 : SAMPLE_CONTENT.sopStorage.v2;
      const content: PageContent = {
        ...meta(version),
        title: TITLE,
        webPath: `/spaces/NSQ/pages/${SAMPLE_SOP_PAGE_ID}`,
        // The fixtures are storage bodies; the snapshot builder normalizes either representation.
        representation: 'STORAGE',
        body: new TextEncoder().encode(body),
        retrievedAt: options.clock.now(),
        accessContext: 'INVOKING_USER',
      };
      return content;
    },
    async getPageVersionMetadata(ctx, _as, pageId) {
      if (ctx.workspace !== 'SAMPLE') throw new GatewayError('FORBIDDEN');
      return meta(await page(ctx, pageId));
    },
    checkPageReadAccess(ctx, as, pageId) {
      return Promise.resolve().then(() => {
        requireReader(ctx, as);
        return pageId === SAMPLE_SOP_PAGE_ID ? 'ALLOWED' : 'NOT_FOUND';
      });
    },
  };
}
