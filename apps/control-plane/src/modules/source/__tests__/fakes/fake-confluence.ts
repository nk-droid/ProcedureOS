import { GatewayError } from '@procedureos/atlassian-gateway';
import type { Instant, TrustedContext } from '@procedureos/contracts';
import type {
  ConfluencePageContent,
  ConfluencePageStatus,
  ConfluencePageVersionMeta,
  ConfluenceSourcePort,
  PageReadAccess,
  SourcePrincipalMode,
  SourceRepresentation,
} from '../../ports/confluence-source.port.js';
import { requireUserMode } from '../../ports/confluence-source.port.js';

/**
 * A programmable `ConfluenceSourcePort` for offline tests (T04-004): pages with versions, bodies,
 * statuses and per-user access, injected failures and latency. Body reads follow the gateway:
 * trashed and deleted pages read as `NOT_FOUND`. `[VERIFY: SPK-03]` Shapes follow the recorded
 * gateway fixtures, not a live page.
 */

export type FakePageVersion = {
  readonly version: number;
  readonly editedAt: Instant;
  readonly editedByAccountId?: string;
  readonly adf?: string;
  readonly storage?: string;
};

export type FakePage = {
  readonly pageId: string;
  readonly spaceId: string;
  readonly title: string;
  readonly status: ConfluencePageStatus;
  readonly versions: readonly FakePageVersion[];
  /** Whether the invoking user may read it; default true. */
  readonly readable?: boolean;
};

export type FakeCall = {
  readonly method: 'getPageForImport' | 'getPageVersionMetadata' | 'checkPageReadAccess';
  readonly pageId: string;
  readonly as: SourcePrincipalMode;
};

const encoder = new TextEncoder();

export class FakeConfluenceSource implements ConfluenceSourcePort {
  readonly calls: FakeCall[] = [];
  readonly #pages = new Map<string, FakePage>();
  readonly #failures = new Map<string, GatewayError[]>();
  readonly #now: () => Instant;
  #latency: () => Promise<void> = () => Promise.resolve();

  constructor(
    pages: readonly FakePage[] = [],
    now: () => Instant = () => '2026-12-10T12:00:00.000Z' as Instant,
  ) {
    for (const page of pages) this.#pages.set(page.pageId, page);
    this.#now = now;
  }

  /** Replaces or adds a page, e.g. to publish a new version. */
  setPage(page: FakePage): void {
    this.#pages.set(page.pageId, page);
  }

  /** The next calls for `pageId` fail with these errors, in order. */
  failNext(pageId: string, ...errors: GatewayError[]): void {
    this.#failures.set(pageId, [...(this.#failures.get(pageId) ?? []), ...errors]);
  }

  /** Runs before every call that reaches the fake "network". */
  setLatency(latency: () => Promise<void>): void {
    this.#latency = latency;
  }

  async #io(
    method: FakeCall['method'],
    pageId: string,
    as: SourcePrincipalMode,
  ): Promise<FakePage> {
    this.calls.push({ method, pageId, as });
    await this.#latency();
    const failure = this.#failures.get(pageId)?.shift();
    if (failure !== undefined) throw failure;
    const page = this.#pages.get(pageId);
    if (page === undefined) throw new GatewayError('NOT_FOUND');
    if (as === 'USER' && page.readable === false) throw new GatewayError('SOURCE_ACCESS_DENIED');
    return page;
  }

  #meta(page: FakePage, version: FakePageVersion): ConfluencePageVersionMeta {
    const meta = {
      pageId: page.pageId,
      spaceId: page.spaceId,
      version: version.version,
      editedAt: version.editedAt,
      status: page.status,
    };
    return version.editedByAccountId === undefined
      ? meta
      : { ...meta, editedByAccountId: version.editedByAccountId };
  }

  async getPageForImport(
    ctx: TrustedContext,
    as: SourcePrincipalMode,
    pageId: string,
    options: { readonly representation: SourceRepresentation; readonly version?: number },
  ): Promise<ConfluencePageContent> {
    requireUserMode(ctx, as);
    const page = await this.#io('getPageForImport', pageId, as);
    if (page.status === 'TRASHED' || page.status === 'DELETED') throw new GatewayError('NOT_FOUND');
    const version =
      options.version === undefined
        ? page.versions.at(-1)
        : page.versions.find((v) => v.version === options.version);
    if (version === undefined) throw new GatewayError('NOT_FOUND');
    const body = options.representation === 'ADF' ? version.adf : version.storage;
    if (body === undefined) throw new GatewayError('SOURCE_UNAVAILABLE');
    return {
      ...this.#meta(page, version),
      title: page.title,
      webPath: `/spaces/FAKE/pages/${page.pageId}`,
      representation: options.representation,
      body: encoder.encode(body),
      retrievedAt: this.#now(),
      accessContext: 'INVOKING_USER',
    };
  }

  async getPageVersionMetadata(
    _ctx: TrustedContext,
    as: SourcePrincipalMode,
    pageId: string,
  ): Promise<ConfluencePageVersionMeta> {
    const page = await this.#io('getPageVersionMetadata', pageId, as);
    const latest = page.versions.at(-1);
    if (latest === undefined) throw new GatewayError('NOT_FOUND');
    return this.#meta(page, latest);
  }

  async checkPageReadAccess(
    ctx: TrustedContext,
    as: SourcePrincipalMode,
    pageId: string,
  ): Promise<PageReadAccess> {
    requireUserMode(ctx, as);
    try {
      await this.#io('checkPageReadAccess', pageId, as);
      return 'ALLOWED';
    } catch (error) {
      if (error instanceof GatewayError && error.code === 'SOURCE_ACCESS_DENIED') return 'DENIED';
      if (error instanceof GatewayError && error.code === 'NOT_FOUND') return 'NOT_FOUND';
      throw error;
    }
  }
}
