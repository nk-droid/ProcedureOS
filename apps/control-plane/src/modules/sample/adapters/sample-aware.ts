import type { GatewayCall, JiraClient } from '@procedureos/atlassian-gateway';
import type { ConfluenceSourcePort } from '../../source/index.js';

/*
 * The seam between live and sample Atlassian ports (judge path A2): a call made with a sample
 * context goes to the fixture, every other call to the live port. The choice is the context's
 * `workspace`, which only the context builder sets; the gateway itself refuses sample contexts, so
 * a port left unwrapped fails closed instead of reaching the real site.
 */

/** Jira clients per call: the fixture for sample contexts, the gateway for live ones. */
export function sampleAwareJiraClients(
  live: (call: GatewayCall) => JiraClient,
  sample: (call: GatewayCall) => JiraClient,
): (call: GatewayCall) => JiraClient {
  return (call) => (call.ctx.workspace === 'SAMPLE' ? sample(call) : live(call));
}

/** The Confluence source port: the fixture SOP for sample contexts, the gateway for live ones. */
export function sampleAwareConfluence(
  live: ConfluenceSourcePort,
  sample: ConfluenceSourcePort,
): ConfluenceSourcePort {
  const port = (workspace: 'LIVE' | 'SAMPLE') => (workspace === 'SAMPLE' ? sample : live);
  return {
    getPageForImport: (ctx, as, pageId, options) =>
      port(ctx.workspace).getPageForImport(ctx, as, pageId, options),
    getPageVersionMetadata: (ctx, as, pageId) =>
      port(ctx.workspace).getPageVersionMetadata(ctx, as, pageId),
    checkPageReadAccess: (ctx, as, pageId) =>
      port(ctx.workspace).checkPageReadAccess(ctx, as, pageId),
  };
}
