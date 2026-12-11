import { loadForgeBridge } from './forge.js';

/**
 * How requests reach the control plane. Production uses Forge Remote (`invokeRemote`, SPK-01 Q01:
 * confirmed for `jira:globalPage`); a surface without it would use a resolver proxy (S15
 * `posProxy`, not built yet) [VERIFY: SPK-01 Q01]. Tests and the local harness inject their own.
 */
export type TransportRequest = {
  readonly path: `/v1/query/${string}` | `/v1/cmd/${string}`;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Record<string, unknown>;
};

export type TransportResponse = { readonly status?: number; readonly body: unknown };

/** Resolves with whatever the control plane answered; rejects only when no response arrived. */
export type Transport = (request: TransportRequest) => Promise<TransportResponse>;

export const forgeRemoteTransport: Transport = async (request) => {
  const { invokeRemote } = await loadForgeBridge();
  const response = await invokeRemote({
    path: request.path,
    method: 'POST',
    headers: { 'content-type': 'application/json', ...request.headers },
    body: request.body,
  });
  return { status: response.status, body: response.body };
};
