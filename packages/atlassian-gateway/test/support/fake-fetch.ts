import { response } from '../../src/testing/responses.js';
import type { FetchInit, FetchLike } from '../../src/transport/forge-remote.js';
import type { TransportResponse } from '../../src/transport/transport.js';

export type FetchReply = (url: string, init: FetchInit) => Promise<TransportResponse>;

/** Plays `replies` in order, then repeats the last; records every call. Never touches a network. */
export class FakeFetch {
  readonly calls: { readonly url: string; readonly init: FetchInit }[] = [];
  readonly #replies: FetchReply[];

  constructor(replies: readonly FetchReply[]) {
    this.#replies = [...replies];
  }

  readonly fetch: FetchLike = (url, init) => {
    this.calls.push({ url, init });
    const reply = this.#replies.length > 1 ? this.#replies.shift() : this.#replies[0];
    if (reply === undefined) return Promise.reject(new Error('no scripted reply'));
    return reply(url, init);
  };

  bearers(): (string | undefined)[] {
    return this.calls.map((call) => call.init.headers['authorization']);
  }
}

export const ok =
  (value: unknown): FetchReply =>
  () =>
    Promise.resolve(response(200, JSON.stringify(value), { 'content-type': 'application/json' }));
export const status =
  (code: number): FetchReply =>
  () =>
    Promise.resolve(response(code, '{"message":"upstream text"}'));
export const fetchFails =
  (code?: string): FetchReply =>
  () =>
    Promise.reject(
      new TypeError(
        'fetch failed',
        code === undefined ? undefined : { cause: Object.assign(new Error(code), { code }) },
      ),
    );
