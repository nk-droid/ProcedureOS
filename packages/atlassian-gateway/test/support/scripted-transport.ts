import { TransportError } from '../../src/transport/transport.js';
import type {
  AtlassianTransport,
  TransportRequest,
  TransportResponse,
  TransportSendOptions,
} from '../../src/transport/transport.js';
import type { ManualTime } from './manual-time.js';
import { textStream } from './streams.js';

export type Reply = (
  request: TransportRequest,
  options: TransportSendOptions,
) => Promise<TransportResponse>;

export function response(
  status: number,
  body: string | ReadableStream<Uint8Array> | null = null,
  headers: Readonly<Record<string, string>> = {},
): TransportResponse {
  const lower = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    status,
    headers: { get: (name) => lower.get(name.toLowerCase()) ?? null },
    body: typeof body === 'string' ? textStream(body) : body,
  };
}

export const respond =
  (
    status: number,
    body: string | ReadableStream<Uint8Array> | null = null,
    headers: Readonly<Record<string, string>> = {},
  ): Reply =>
  () =>
    Promise.resolve(response(status, body, headers));

export const json = (
  status: number,
  value: unknown,
  headers: Readonly<Record<string, string>> = {},
): Reply => respond(status, JSON.stringify(value), headers);

/** Never answers; rejects when the gateway aborts, like `fetch` with a signal. */
export const hang: Reply = (_request, { signal }) =>
  new Promise((_resolve, reject) => {
    signal.addEventListener(
      'abort',
      () => {
        reject(new Error('aborted'));
      },
      { once: true },
    );
  });

export const connectRefused: Reply = () =>
  Promise.reject(new TransportError('NOT_SENT', 'connect ECONNREFUSED'));

export const socketReset: Reply = () => Promise.reject(new Error('socket hang up'));

export type RecordedCall = {
  readonly request: TransportRequest;
  readonly as: TransportSendOptions['as'];
  readonly atMs: number;
};

/** Plays `replies` in order, then repeats the last one; records what it was asked to send. */
export class ScriptedTransport implements AtlassianTransport {
  readonly kind = 'FORGE_REMOTE' as const;
  readonly calls: RecordedCall[] = [];
  readonly #time: ManualTime;
  readonly #replies: Reply[];

  constructor(time: ManualTime, replies: readonly Reply[]) {
    this.#time = time;
    this.#replies = [...replies];
  }

  send(request: TransportRequest, options: TransportSendOptions): Promise<TransportResponse> {
    this.calls.push({ request, as: options.as, atMs: this.#time.ms });
    const reply = this.#replies.length > 1 ? this.#replies.shift() : this.#replies[0];
    if (reply === undefined) return Promise.reject(new Error('no scripted reply'));
    return reply(request, options);
  }
}
