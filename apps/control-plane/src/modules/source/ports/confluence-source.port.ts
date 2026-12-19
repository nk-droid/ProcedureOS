import { GatewayError } from '@procedureos/atlassian-gateway';
import type { AccessContext, Instant, TrustedContext } from '@procedureos/contracts';

/**
 * What S04 needs from Confluence (S04 design §4.5, S04-DR-003, S04-DR-073, S04-DR-090), defined
 * by the consumer and implemented over the S15 gateway. Bodies are read only as the invoking user;
 * version metadata may be read as the user or the app. Failures are gateway errors with catalog
 * codes: `SOURCE_UNAVAILABLE`, `SOURCE_ACCESS_DENIED`, `NOT_FOUND`, `RATE_LIMITED` (with
 * `retryAfterSeconds`), and `FORBIDDEN` for a principal the call does not allow.
 */

export type SourcePrincipalMode = 'USER' | 'APP';

export type ConfluencePageStatus =
  'CURRENT' | 'ARCHIVED' | 'DRAFT' | 'TRASHED' | 'DELETED' | 'UNKNOWN';

export type ConfluencePageVersionMeta = {
  readonly pageId: string;
  readonly spaceId: string;
  readonly version: number;
  readonly editedAt: Instant;
  readonly editedByAccountId?: string;
  readonly status: ConfluencePageStatus;
  readonly minorEdit?: boolean;
};

export type SourceRepresentation = 'ADF' | 'STORAGE';

export type ConfluencePageContent = ConfluencePageVersionMeta & {
  /** CONFIDENTIAL. */
  readonly title: string;
  /** Site-relative web path; `webUrl` when the response carried the site base. */
  readonly webPath: string;
  readonly webUrl?: string;
  readonly createdAt?: Instant;
  readonly createdByAccountId?: string;
  readonly representation: SourceRepresentation;
  /** The body exactly as Confluence returned it, UTF-8; `rawHash` is taken over these bytes. */
  readonly body: Uint8Array;
  readonly retrievedAt: Instant;
  readonly accessContext: AccessContext;
};

export type PageReadAccess = 'ALLOWED' | 'DENIED' | 'NOT_FOUND';

export type ConfluenceSourcePort = {
  /** USER only; anything else throws `FORBIDDEN` before any I/O. */
  getPageForImport(
    ctx: TrustedContext,
    as: SourcePrincipalMode,
    pageId: string,
    options: { readonly representation: SourceRepresentation; readonly version?: number },
  ): Promise<ConfluencePageContent>;
  getPageVersionMetadata(
    ctx: TrustedContext,
    as: SourcePrincipalMode,
    pageId: string,
  ): Promise<ConfluencePageVersionMeta>;
  /** USER only. `[VERIFY: SPK-03]` Confluence may answer a restricted page with 404 (Q13). */
  checkPageReadAccess(
    ctx: TrustedContext,
    as: SourcePrincipalMode,
    pageId: string,
  ): Promise<PageReadAccess>;
};

/** Bodies and access checks run as the invoking user only (S04-DR-003); checked before any I/O. */
export function requireUserMode(ctx: TrustedContext, as: SourcePrincipalMode): void {
  const person = ctx.principal.type === 'USER';
  if (as !== 'USER' || !person || !ctx.tokens.user) {
    throw new GatewayError('FORBIDDEN', { detail: { policyReason: 'PRINCIPAL_MODE' } });
  }
}

/**
 * The read-access proof for a page runs as the invoking user's own token, for a person or for an
 * agent acting for one (S00 §19.9: display reads are allowed to agents). It reads no body.
 */
export function requireUserTokenForProof(ctx: TrustedContext, as: SourcePrincipalMode): void {
  const person = ctx.principal.type === 'USER' || ctx.principal.type === 'AGENT_ON_BEHALF_OF_USER';
  if (as !== 'USER' || !person || !ctx.tokens.user) {
    throw new GatewayError('FORBIDDEN', { detail: { policyReason: 'PRINCIPAL_MODE' } });
  }
}
