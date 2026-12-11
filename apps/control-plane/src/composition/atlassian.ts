import {
  RequestTokenScope,
  TokenLeaseStore,
  createTokenProvider,
} from '@procedureos/atlassian-gateway';
import type {
  ForgeTokenProvider,
  GatewayMode,
  RequestTokenSource,
} from '@procedureos/atlassian-gateway';
import type { Clock } from '@procedureos/contracts';
import type { BuiltContext } from '../kernel/fit/context-builder.js';
import type { GatewayTokenReader, TokenKind } from '../kernel/fit/token-vault.js';
import type { RouteDispatcher } from '../kernel/http/dispatch.js';

const VAULT_KIND: Readonly<Record<GatewayMode, TokenKind>> = { USER: 'user', APP: 'app' };

/**
 * The gateway's view of one request's tokens (S15 design §5.4): values come from the kernel vault
 * at send time, so a vault cleared when the response ends yields nothing.
 */
export function requestTokenSource(
  built: BuiltContext,
  read: GatewayTokenReader,
): RequestTokenSource {
  const { tokens, context } = built;
  return {
    cloudId: context.cloudId,
    receivedAt: context.receivedAt,
    read: (as) => read(tokens, VAULT_KIND[as]),
  };
}

/** Forge Remote token plumbing for the `api` role (D-10 transport (b), T15-006). */
export type AtlassianTokens = {
  readonly scope: RequestTokenScope;
  /** API-role memory only; cleared on shutdown. */
  readonly leases: TokenLeaseStore;
  readonly provider: ForgeTokenProvider;
  /** Runs every dispatch inside its request's token scope. */
  readonly scoped: (dispatcher: RouteDispatcher) => RouteDispatcher;
};

/** `read` is the vault reader the composition root claimed (`claimGatewayTokenReader`). */
export function composeAtlassianTokens(deps: {
  readonly clock: Clock;
  readonly read: GatewayTokenReader;
}): AtlassianTokens {
  const scope = new RequestTokenScope();
  const leases = new TokenLeaseStore(deps.clock);
  const provider = createTokenProvider({ scope, leases, clock: deps.clock });
  return {
    scope,
    leases,
    provider,
    scoped: (dispatcher) => ({
      describe: (name) => dispatcher.describe(name),
      dispatch: (input) =>
        scope.run(requestTokenSource(input.built, deps.read), () => dispatcher.dispatch(input)),
    }),
  };
}
