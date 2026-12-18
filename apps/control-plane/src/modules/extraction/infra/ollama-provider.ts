import { AiProviderError, formatInstant } from '@procedureos/contracts';
import type {
  AiAbortSignal,
  AiCallMeta,
  AiProvider,
  AiProviderHealth,
  Instant,
  StructuredGenerationRequest,
  StructuredGenerationResult,
} from '@procedureos/contracts';
import type { Secret } from '@procedureos/kernel';
import { parsePdl } from '@procedureos/pdl';
import { z } from 'zod';
import { readModelReply, repairNote } from './model-reply.js';

/*
 * The Ollama adapter of the AI provider port (judge-path plan §4 B1): `POST {host}/api/chat`, not
 * streamed, temperature 0. Ollama's cloud (https://ollama.com) takes no `format` schema, so the
 * schema travels in the prompt and the reply is checked with zod; a self-hosted Ollama also gets
 * `format`. 429 and 5xx are retried with bounded backoff (honouring Retry-After); 401/403 and
 * 400/404 are not. The key is a kernel `Secret`, revealed only into the Authorization header.
 * Nothing here logs: prompts, replies and the key never leave this file except as the request.
 */

export type FetchLike = (
  url: string,
  init: {
    readonly method: string;
    readonly headers: Record<string, string>;
    readonly body?: string;
    readonly signal: AbortSignal;
  },
) => Promise<{
  readonly status: number;
  readonly headers: { get(name: string): string | null };
  text(): Promise<string>;
}>;

export type OllamaProviderOptions = {
  /** Default https://ollama.com (Ollama's cloud). */
  readonly host: string;
  readonly apiKey: Secret | null;
  readonly model: string;
  readonly fetch?: FetchLike;
  readonly sleep?: (ms: number) => Promise<void>;
  /** Monotonic milliseconds, for durations. */
  readonly monotonicMs?: () => number;
  readonly now?: () => Instant;
  /** Retries after the first attempt, for 429 and 5xx. Default 2. */
  readonly maxRetries?: number;
  /** Context window asked for. Default 32,768 tokens. */
  readonly numCtx?: number;
  readonly keepAlive?: string;
};

const OllamaChatResponse = z.object({
  model: z.string().max(200).optional(),
  message: z.object({ content: z.string() }).optional(),
  done_reason: z.string().max(40).optional(),
  prompt_eval_count: z.number().int().min(0).optional(),
  eval_count: z.number().int().min(0).optional(),
  total_duration: z.number().min(0).optional(),
});

const OllamaTags = z.object({
  models: z.array(z.object({ name: z.string().max(200) })).max(1000),
});

const MAX_BACKOFF_MS = 10_000;

export function isOllamaCloud(host: string): boolean {
  try {
    const { hostname } = new URL(host);
    return hostname === 'ollama.com' || hostname.endsWith('.ollama.com');
  } catch {
    return false;
  }
}

function retryAfterMs(value: string | null): number | undefined {
  if (value === null) return undefined;
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds >= 0
    ? Math.min(seconds * 1000, MAX_BACKOFF_MS)
    : undefined;
}

function errorFor(status: number, retryAfter: number | undefined): AiProviderError {
  if (status === 401 || status === 403) return new AiProviderError('AUTH');
  if (status === 429) {
    return new AiProviderError('RATE_LIMITED', {
      ...(retryAfter === undefined ? {} : { retryAfterMs: retryAfter }),
    });
  }
  if (status === 503 || status === 529) return new AiProviderError('OVERLOADED');
  if (status >= 500) return new AiProviderError('UNAVAILABLE');
  return new AiProviderError('BAD_REQUEST');
}

function linkedSignal(timeoutMs: number, outer: AiAbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return outer instanceof AbortSignal ? AbortSignal.any([timeout, outer]) : timeout;
}

function decode<T>(text: string, schema: z.ZodType<T>): T | null {
  const parsed = parsePdl(text, { format: 'json' });
  if (!parsed.ok) return null;
  const result = schema.safeParse(structuredClone(parsed.value));
  return result.success ? result.data : null;
}

export class OllamaProvider implements AiProvider {
  readonly key = 'ollama' as const;
  readonly model: string;
  readonly #host: string;
  readonly #apiKey: Secret | null;
  readonly #fetch: FetchLike;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #monotonicMs: () => number;
  readonly #now: () => Instant;
  readonly #maxRetries: number;
  readonly #numCtx: number;
  readonly #keepAlive: string | undefined;
  readonly #cloud: boolean;

  constructor(options: OllamaProviderOptions) {
    this.model = options.model;
    this.#host = options.host.replace(/\/+$/, '');
    this.#apiKey = options.apiKey;
    this.#fetch = options.fetch ?? ((url, init) => fetch(url, init));
    this.#sleep =
      options.sleep ??
      ((ms) =>
        new Promise((resolve) => {
          setTimeout(resolve, ms);
        }));
    this.#monotonicMs = options.monotonicMs ?? (() => performance.now());
    this.#now = options.now ?? (() => formatInstant(new Date(Date.now())));
    this.#maxRetries = options.maxRetries ?? 2;
    this.#numCtx = options.numCtx ?? 32_768;
    this.#keepAlive = options.keepAlive;
    this.#cloud = isOllamaCloud(this.#host);
  }

  #headers(): Record<string, string> {
    return {
      'content-type': 'application/json',
      ...(this.#apiKey === null ? {} : { authorization: `Bearer ${this.#apiKey.reveal()}` }),
    };
  }

  /** One HTTP exchange with retries for 429 and 5xx; network failures count as UNAVAILABLE. */
  async #send(
    path: string,
    method: 'GET' | 'POST',
    body: string | undefined,
    timeoutMs: number,
    signal: AiAbortSignal,
  ): Promise<{ text: string; retries: number; requestId: string | null }> {
    for (let attempt = 0; ; attempt += 1) {
      if (signal.aborted) throw new AiProviderError('TIMEOUT', { retryable: false });
      let error: AiProviderError;
      try {
        const response = await this.#fetch(`${this.#host}${path}`, {
          method,
          headers: this.#headers(),
          ...(body === undefined ? {} : { body }),
          signal: linkedSignal(timeoutMs, signal),
        });
        const requestId = response.headers.get('x-request-id');
        if (response.status >= 200 && response.status < 300) {
          return { text: await response.text(), retries: attempt, requestId };
        }
        error = errorFor(response.status, retryAfterMs(response.headers.get('retry-after')));
      } catch (caught) {
        if (caught instanceof AiProviderError) throw caught;
        const name = caught instanceof Error ? caught.name : '';
        error =
          name === 'TimeoutError' || name === 'AbortError'
            ? new AiProviderError('TIMEOUT', { retryable: false })
            : new AiProviderError('UNAVAILABLE');
      }
      if (!error.retryable || attempt >= this.#maxRetries) throw error;
      await this.#sleep(error.retryAfterMs ?? Math.min(1000 * 2 ** attempt, MAX_BACKOFF_MS));
    }
  }

  async generateStructured<T>(
    req: StructuredGenerationRequest<T>,
    signal: AiAbortSignal,
  ): Promise<StructuredGenerationResult<T>> {
    const user = [
      ...(req.stableContext === null ? [] : [req.stableContext]),
      req.instruction,
      ...(req.repair === undefined ? [] : [repairNote(req.repair.issues)]),
    ].join('\n\n');
    const body = JSON.stringify({
      model: this.model,
      messages: [
        { role: 'system', content: req.system.text },
        { role: 'user', content: user },
      ],
      stream: false,
      options: { temperature: 0, num_ctx: this.#numCtx, num_predict: req.maxOutputTokens },
      ...(this.#keepAlive === undefined ? {} : { keep_alive: this.#keepAlive }),
      ...(this.#cloud ? {} : { format: req.schema.jsonSchema }),
    });
    const started = this.#monotonicMs();
    const sent = await this.#send('/api/chat', 'POST', body, req.timeoutMs, signal);
    const reply = decode(sent.text, OllamaChatResponse);
    if (reply?.message === undefined) throw new AiProviderError('UNAVAILABLE');
    const meta: AiCallMeta = {
      requestedModel: this.model,
      servedModel: reply.model ?? this.model,
      fallbackUsed: false,
      requestId: sent.requestId,
      durationMs: Math.max(0, Math.round(this.#monotonicMs() - started)),
      usage: {
        inputTokens: reply.prompt_eval_count ?? 0,
        outputTokens: reply.eval_count ?? 0,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
      },
      sdkRetries: sent.retries,
    };
    if (reply.done_reason === 'length') return { kind: 'TRUNCATED', meta };
    const outcome = readModelReply(reply.message.content, req.schema.zod);
    if (outcome.ok) return { kind: 'OK', value: outcome.value, meta };
    return { kind: 'INVALID_OUTPUT', issues: outcome.issues, outputHash: outcome.outputHash, meta };
  }

  /** The models the host serves (`GET /api/tags`). */
  async listModels(timeoutMs = 10_000): Promise<string[]> {
    const sent = await this.#send('/api/tags', 'GET', undefined, timeoutMs, { aborted: false });
    return decode(sent.text, OllamaTags)?.models.map((m) => m.name) ?? [];
  }

  async health(): Promise<AiProviderHealth> {
    const checkedAt = this.#now();
    try {
      const models = await this.listModels();
      return models.includes(this.model)
        ? { status: 'OK', checkedAt }
        : { status: 'DEGRADED', checkedAt, detail: 'MODEL_NOT_LISTED' };
    } catch (error) {
      const code = error instanceof AiProviderError ? error.code : 'UNAVAILABLE';
      return { status: 'UNAVAILABLE', checkedAt, detail: code };
    }
  }
}
