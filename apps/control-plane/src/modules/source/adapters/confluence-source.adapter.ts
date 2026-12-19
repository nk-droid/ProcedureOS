import { GatewayError } from '@procedureos/atlassian-gateway';
import type {
  ConfluenceClient,
  ConfluencePageVersionMetadata,
  GatewayCall,
} from '@procedureos/atlassian-gateway';
import type { TrustedContext } from '@procedureos/contracts';
import type {
  ConfluencePageContent,
  ConfluencePageStatus,
  ConfluencePageVersionMeta,
  ConfluenceSourcePort,
  PageReadAccess,
  SourcePrincipalMode,
  SourceRepresentation,
} from '../ports/confluence-source.port.js';
import { requireUserMode, requireUserTokenForProof } from '../ports/confluence-source.port.js';

/** A user-mode source-import call: the only call that may read a page body (S15-DR-016). */
export type SourceImportCall = GatewayCall & {
  readonly operationClass: 'SOURCE_IMPORT';
  readonly as: 'USER';
};

export type ConfluenceSourceClients = {
  /** `(call) => createConfluenceClient(core, call)`. */
  readonly forImport: (
    call: SourceImportCall,
  ) => Pick<ConfluenceClient<SourceImportCall>, 'getPage'>;
  readonly forMetadata: (call: GatewayCall) => Pick<ConfluenceClient, 'getPageVersionMetadata'>;
};

const STATUS: Readonly<Record<ConfluencePageVersionMetadata['status'], ConfluencePageStatus>> = {
  current: 'CURRENT',
  archived: 'ARCHIVED',
  draft: 'DRAFT',
  trashed: 'TRASHED',
  deleted: 'DELETED',
  unknown: 'UNKNOWN',
};

const FORMAT = { ADF: 'atlas_doc_format', STORAGE: 'storage' } as const;

function meta(page: ConfluencePageVersionMetadata): ConfluencePageVersionMeta {
  const out: { -readonly [K in keyof ConfluencePageVersionMeta]: ConfluencePageVersionMeta[K] } = {
    pageId: page.pageId,
    spaceId: page.spaceId,
    version: page.version,
    editedAt: page.versionCreatedAt,
    status: STATUS[page.status],
  };
  if (page.versionAuthorAccountId !== undefined)
    out.editedByAccountId = page.versionAuthorAccountId;
  if (page.minorEdit !== undefined) out.minorEdit = page.minorEdit;
  return out;
}

const encoder = new TextEncoder();

/** `ConfluenceSourcePort` over the S15 gateway (T04-004). */
export class GatewayConfluenceSource implements ConfluenceSourcePort {
  readonly #clients: ConfluenceSourceClients;

  constructor(clients: ConfluenceSourceClients) {
    this.#clients = clients;
  }

  async getPageForImport(
    ctx: TrustedContext,
    as: SourcePrincipalMode,
    pageId: string,
    options: { readonly representation: SourceRepresentation; readonly version?: number },
  ): Promise<ConfluencePageContent> {
    requireUserMode(ctx, as);
    const client = this.#clients.forImport({ ctx, operationClass: 'SOURCE_IMPORT', as: 'USER' });
    const body = FORMAT[options.representation];
    const { page, meta: gatewayMeta } = await client.getPage(
      pageId,
      options.version === undefined ? { body } : { body, version: options.version },
    );
    const content: { -readonly [K in keyof ConfluencePageContent]: ConfluencePageContent[K] } = {
      ...meta(page),
      title: page.title,
      webPath: page.webPath,
      representation: options.representation,
      body: encoder.encode(page.body.value),
      retrievedAt: gatewayMeta.retrievedAt,
      accessContext: gatewayMeta.accessContext,
    };
    if (page.webUrl !== undefined) content.webUrl = page.webUrl;
    if (page.createdAt !== undefined) content.createdAt = page.createdAt;
    if (page.createdByAccountId !== undefined) content.createdByAccountId = page.createdByAccountId;
    return content;
  }

  async getPageVersionMetadata(
    ctx: TrustedContext,
    as: SourcePrincipalMode,
    pageId: string,
  ): Promise<ConfluencePageVersionMeta> {
    const client = this.#clients.forMetadata({
      ctx,
      operationClass: 'SOURCE_VERSION_METADATA',
      as,
    });
    return meta(await client.getPageVersionMetadata(pageId));
  }

  async checkPageReadAccess(
    ctx: TrustedContext,
    as: SourcePrincipalMode,
    pageId: string,
  ): Promise<PageReadAccess> {
    requireUserTokenForProof(ctx, as);
    try {
      // An agent has no version-metadata cell in the gateway policy; its proof is a display read.
      const client = this.#clients.forMetadata({
        ctx,
        operationClass:
          ctx.principal.type === 'AGENT_ON_BEHALF_OF_USER'
            ? 'DISPLAY_READ'
            : 'SOURCE_VERSION_METADATA',
        as: 'USER',
      });
      meta(await client.getPageVersionMetadata(pageId));
      return 'ALLOWED';
    } catch (error) {
      if (error instanceof GatewayError && error.code === 'SOURCE_ACCESS_DENIED') return 'DENIED';
      if (error instanceof GatewayError && error.code === 'NOT_FOUND') return 'NOT_FOUND';
      throw error;
    }
  }
}
