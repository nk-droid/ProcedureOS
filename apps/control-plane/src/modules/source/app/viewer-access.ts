import type { Instant, TrustedContext } from '@procedureos/contracts';
import type { ConfluenceSourcePort } from '../ports/confluence-source.port.js';

export type ViewerAccessOptions = {
  /** How long an answer is reused; default 60 s (S04 design §6). */
  readonly ttlMs?: number;
  /** Entries kept, least recently used dropped first; default 10,000. */
  readonly maxEntries?: number;
};

type Entry = { readonly allowed: boolean; readonly expiresAt: number };

/**
 * The viewer re-check of S04-DR-131: page content goes only to a viewer Confluence lets read the
 * page now, asked as that user through the gateway. Answers are cached per (tenant, account, page)
 * for 60 s in a bounded LRU; a refusal replaces an earlier grant at once. Anything that is not a
 * clear grant reads as no access: other principals (agents, the app), a missing user token and
 * gateway failures, which are not cached (fail closed).
 */
export class ViewerAccessService {
  readonly #confluence: Pick<ConfluenceSourcePort, 'checkPageReadAccess'>;
  readonly #ttlMs: number;
  readonly #maxEntries: number;
  readonly #entries = new Map<string, Entry>();

  constructor(
    confluence: Pick<ConfluenceSourcePort, 'checkPageReadAccess'>,
    options: ViewerAccessOptions = {},
  ) {
    this.#confluence = confluence;
    this.#ttlMs = options.ttlMs ?? 60_000;
    this.#maxEntries = options.maxEntries ?? 10_000;
  }

  async canRead(ctx: TrustedContext, pageId: string, now: Instant): Promise<boolean> {
    const { principal } = ctx;
    // An agent acts for its user with that user's own token, so it reads what the user reads.
    if (
      (principal.type !== 'USER' && principal.type !== 'AGENT_ON_BEHALF_OF_USER') ||
      !ctx.tokens.user
    ) {
      return false;
    }
    const key = `${ctx.tenantId}\u0000${principal.accountId}\u0000${pageId}`;
    const at = Date.parse(now);
    const cached = this.#entries.get(key);
    this.#entries.delete(key);
    if (cached !== undefined && cached.expiresAt > at) {
      this.#entries.set(key, cached);
      return cached.allowed;
    }
    let allowed: boolean;
    try {
      allowed = (await this.#confluence.checkPageReadAccess(ctx, 'USER', pageId)) === 'ALLOWED';
    } catch {
      return false;
    }
    this.#entries.set(key, { allowed, expiresAt: at + this.#ttlMs });
    for (const oldest of this.#entries.keys()) {
      if (this.#entries.size <= this.#maxEntries) break;
      this.#entries.delete(oldest);
    }
    return allowed;
  }

  /** Drops every answer for an account, e.g. after its roles changed. */
  invalidateAccount(tenantId: string, accountId: string): void {
    const prefix = `${tenantId}\u0000${accountId}\u0000`;
    for (const key of this.#entries.keys()) {
      if (key.startsWith(prefix)) this.#entries.delete(key);
    }
  }
}
