import { zHttpsUrl } from '@procedureos/contracts';
import type { GatewayMeta } from '../call.js';
import { GatewayError } from '../errors/gateway-error.js';
import type { JiraOperation } from './operation.js';
import { JIRA_PATHS, NUMERIC_ID, requireMatch, requireText } from './paths.js';
import { zRemoteLinkResult } from './schemas.js';

/** A backlink from an issue to a ProcedureOS run, CAPA case or procedure (design §4.1). */
export type JiraRemoteLink = {
  /** The natural key the upsert matches on, e.g. `procedureos:run=run_01…`. */
  readonly globalId: string;
  /** HTTPS, no credentials, no IP literals or private-network hosts. */
  readonly url: string;
  /** Single line, 1–255 characters. */
  readonly title: string;
  /** A 16×16 icon over HTTPS. */
  readonly iconUrl?: string;
};

/** How ProcedureOS links name their source application. [VERIFY: SPK-03 Q06] */
const REMOTE_LINK_APPLICATION = Object.freeze({ type: 'com.procedureos', name: 'ProcedureOS' });
const GLOBAL_ID = /^[A-Za-z0-9][A-Za-z0-9:_.=&/-]{0,254}$/;
const TITLE_MAX = 255;
const zUrl = zHttpsUrl();

function requireUrl(value: unknown): string {
  const parsed = zUrl.safeParse(value);
  if (!parsed.success) throw new GatewayError('VALIDATION_FAILED');
  return parsed.data;
}

/**
 * Creates or updates the remote link with this `globalId` (a natural-key upsert, so a retry is
 * safe). A lost response is `EXTERNAL_RESULT_UNKNOWN`; the caller re-reads before deciding.
 * [VERIFY: SPK-03 Q06]
 */
export async function upsertRemoteLink(
  op: JiraOperation,
  issueId: string,
  link: JiraRemoteLink,
): Promise<{ remoteLinkId: string; meta: GatewayMeta }> {
  const id = requireMatch(issueId, NUMERIC_ID);
  const title = requireText(link.title, 1, TITLE_MAX);
  const object = {
    url: requireUrl(link.url),
    title,
    ...(link.iconUrl === undefined
      ? {}
      : { icon: { url16x16: requireUrl(link.iconUrl), title: REMOTE_LINK_APPLICATION.name } }),
  };
  const result = await op.execute({
    product: 'JIRA',
    method: 'POST',
    path: JIRA_PATHS.remoteLinks(id),
    body: {
      globalId: requireMatch(link.globalId, GLOBAL_ID),
      application: { ...REMOTE_LINK_APPLICATION },
      object,
    },
    operation: 'jira.upsertRemoteLink',
    kind: 'WRITE',
    schema: zRemoteLinkResult,
  });
  return { ...result.value, meta: result.meta };
}
