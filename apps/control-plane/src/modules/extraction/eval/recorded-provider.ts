import {
  AI_PROVIDER_ERROR_CODES,
  AiProviderError,
  DRAFTING_PASS_KEYS,
  formatInstant,
} from '@procedureos/contracts';
import type {
  AiProvider,
  AiProviderHealth,
  DraftingPassKey,
  StructuredGenerationRequest,
  StructuredGenerationResult,
} from '@procedureos/contracts';
import { parsePdl } from '@procedureos/pdl';
import { z } from 'zod';
import { readModelReply } from '../infra/model-reply.js';

/*
 * The recorded-response provider double (judge-path plan §4 B6): replays hand-written replies,
 * pass by pass, through the same reply reader as the Ollama adapter. No network. Recordings are
 * SYNTHETIC: written by hand to the shape a model answers in, not captured from a model.
 */

const RecordedCall = z.strictObject({
  pass: z.enum(DRAFTING_PASS_KEYS),
  /** A reply object (sent as JSON text), or `content`: the raw text, fences and all. */
  reply: z.unknown().optional(),
  content: z.string().max(200_000).optional(),
  truncated: z.boolean().optional(),
  error: z.enum(AI_PROVIDER_ERROR_CODES).optional(),
  usage: z.strictObject({ input: z.number().int().min(0), output: z.number().int().min(0) }),
  durationMs: z.number().int().min(0),
  note: z.string().max(500).optional(),
});

export const Recording = z.strictObject({
  synthetic: z.literal(true),
  note: z.string().min(1).max(2_000),
  model: z.string().min(1).max(200),
  calls: z.array(RecordedCall).max(50),
});
export type Recording = z.output<typeof Recording>;

/** Parses a recording's JSON text (strict JSON, no prototype keys). */
export function parseRecording(text: string): Recording {
  const parsed = parsePdl(text, { format: 'json' });
  if (!parsed.ok) throw new Error('recording is not JSON');
  return Recording.parse(structuredClone(parsed.value));
}

export type RecordedRequest = {
  readonly pass: DraftingPassKey;
  readonly system: string;
  readonly stableContext: string | null;
  readonly instruction: string;
  readonly repaired: boolean;
};

export class RecordedProvider implements AiProvider {
  readonly key = 'fake' as const;
  readonly model: string;
  /** What each call was asked, for tests (never written anywhere). */
  readonly requests: RecordedRequest[] = [];
  readonly #queues = new Map<DraftingPassKey, z.output<typeof RecordedCall>[]>();

  constructor(recording: Recording) {
    this.model = recording.model;
    for (const call of recording.calls) {
      const queue = this.#queues.get(call.pass) ?? [];
      queue.push(call);
      this.#queues.set(call.pass, queue);
    }
  }

  /** Calls not replayed yet. */
  remaining(): number {
    return [...this.#queues.values()].reduce((n, q) => n + q.length, 0);
  }

  generateStructured<T>(
    req: StructuredGenerationRequest<T>,
    _signal: { readonly aborted: boolean },
  ): Promise<StructuredGenerationResult<T>> {
    const pass = DRAFTING_PASS_KEYS.find((key) => req.trace.pass.startsWith(`${key}:`));
    if (pass === undefined) return Promise.reject(new AiProviderError('BAD_REQUEST'));
    this.requests.push({
      pass,
      system: req.system.text,
      stableContext: req.stableContext,
      instruction: req.instruction,
      repaired: req.repair !== undefined,
    });
    const call = this.#queues.get(pass)?.shift();
    if (call === undefined) return Promise.reject(new AiProviderError('UNAVAILABLE'));
    if (call.error !== undefined) return Promise.reject(new AiProviderError(call.error));
    const meta = {
      requestedModel: this.model,
      servedModel: this.model,
      fallbackUsed: false,
      requestId: null,
      durationMs: call.durationMs,
      usage: {
        inputTokens: call.usage.input,
        outputTokens: call.usage.output,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
      },
      sdkRetries: 0,
    };
    if (call.truncated === true) return Promise.resolve({ kind: 'TRUNCATED', meta });
    const content = call.content ?? JSON.stringify(call.reply ?? null);
    const outcome = readModelReply(content, req.schema.zod);
    return Promise.resolve(
      outcome.ok
        ? { kind: 'OK', value: outcome.value, meta }
        : { kind: 'INVALID_OUTPUT', issues: outcome.issues, outputHash: outcome.outputHash, meta },
    );
  }

  health(): Promise<AiProviderHealth> {
    return Promise.resolve({ status: 'OK', checkedAt: formatInstant(new Date(0)) });
  }
}
