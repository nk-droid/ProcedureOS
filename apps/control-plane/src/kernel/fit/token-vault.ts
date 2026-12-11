import type { IncomingHttpHeaders } from 'node:http';
import { inspect } from 'node:util';
import { KernelInvariantError } from '@procedureos/kernel';
import { FORGE_TOKEN_HEADERS } from './claim-paths.js';

export type TokenKind = 'user' | 'app';

const MAX_TOKEN_LENGTH = 8_192;
const TOKEN = /^[A-Za-z0-9._~+/=-]+$/;
const PLACEHOLDER = 'TokenVault [redacted]';

/** Token values live here, keyed by vault, so nothing on the vault object can reveal them. */
const held = new WeakMap<TokenVault, { user: string | null; app: string | null }>();
let readerClaimed = false;

function tokenFrom(value: string | string[] | undefined): string | null {
  // A repeated header is ambiguous; treat it as absent.
  if (typeof value !== 'string') return null;
  const token = value.startsWith('Bearer ') ? value.slice('Bearer '.length) : value;
  return token.length > 0 && token.length <= MAX_TOKEN_LENGTH && TOKEN.test(token) ? token : null;
}

/**
 * Request-scoped holder for Atlassian tokens Forge forwards (S02-DR-009, design §6 TB-04).
 * Callers see availability only. Values are readable solely through the reader granted to the
 * Atlassian gateway transport, never serialized or printed, and dropped when the response ends.
 */
export class TokenVault {
  private constructor(user: string | null, app: string | null) {
    held.set(this, { user, app });
    Object.freeze(this);
  }

  /**
   * Captures forwarded tokens. A user token is kept only when the surface acts for a user; an
   * `APP` surface keeps the app token only.
   */
  static capture(headers: IncomingHttpHeaders, options: { userTokenAllowed: boolean }): TokenVault {
    const user = options.userTokenAllowed ? tokenFrom(headers[FORGE_TOKEN_HEADERS.user]) : null;
    return new TokenVault(user, tokenFrom(headers[FORGE_TOKEN_HEADERS.app]));
  }

  static empty(): TokenVault {
    return new TokenVault(null, null);
  }

  get available(): { readonly user: boolean; readonly app: boolean } {
    const tokens = held.get(this);
    return { user: (tokens?.user ?? null) !== null, app: (tokens?.app ?? null) !== null };
  }

  /** Drops the user token; for surfaces that do not act for a user. */
  dropUserToken(): void {
    held.set(this, { user: null, app: held.get(this)?.app ?? null });
  }

  /** Drops the values; called when the response ends. */
  clear(): void {
    held.set(this, { user: null, app: null });
  }

  toJSON(): never {
    throw new TypeError('TokenVault cannot be serialized');
  }

  toString(): string {
    return PLACEHOLDER;
  }

  [inspect.custom](): string {
    return PLACEHOLDER;
  }
}

const TOKEN_HEADER_NAMES: ReadonlySet<string> = new Set(Object.values(FORGE_TOKEN_HEADERS));

/**
 * Moves the forwarded tokens out of an inbound request (S15 design §5.4): captures both into a
 * vault, then deletes the headers, and their `rawHeaders` entries, so no later hook, handler or
 * log can read them. Runs for every request before authentication; the context builder later
 * drops the user token for surfaces that do not act for a user.
 */
export function takeForwardedTokens(message: {
  readonly headers: IncomingHttpHeaders;
  readonly rawHeaders: string[];
}): TokenVault {
  const vault = TokenVault.capture(message.headers, { userTokenAllowed: true });
  for (const name of TOKEN_HEADER_NAMES) Reflect.deleteProperty(message.headers, name);
  const raw = message.rawHeaders;
  for (let i = raw.length - 2; i >= 0; i -= 2) {
    if (TOKEN_HEADER_NAMES.has((raw[i] ?? '').toLowerCase())) raw.splice(i, 2);
  }
  return vault;
}

export type GatewayTokenReader = (vault: TokenVault, kind: TokenKind) => string | null;

/**
 * Grants token access to `@procedureos/atlassian-gateway` transport (design K-B5). The composition
 * root claims it once and hands it to the gateway; a second claim is a defect.
 */
export function claimGatewayTokenReader(): GatewayTokenReader {
  if (readerClaimed) {
    throw new KernelInvariantError(
      'token_vault.reader_claimed',
      'the gateway token reader was already claimed',
    );
  }
  readerClaimed = true;
  return (vault, kind) => held.get(vault)?.[kind] ?? null;
}
