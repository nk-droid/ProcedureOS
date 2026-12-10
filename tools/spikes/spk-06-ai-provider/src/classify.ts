import type { BetaMessage } from '@anthropic-ai/sdk/resources/beta/messages/messages';

/** S07 §5.6 result classes, applied to a final (non-partial) message. */
export type ResultKind = 'OK' | 'REFUSAL' | 'TRUNCATED' | 'INVALID_OUTPUT';

export type CallMeta = {
  servedModel: string;
  stopReason: string | null;
  refusalCategory: string | null;
  fallbackUsed: boolean;
  inputTokens: number;
  cacheReadInputTokens: number;
  cacheCreationInputTokens: number;
  outputTokens: number;
  inferenceGeo: string | null;
};

export type Classified = { kind: ResultKind; meta: CallMeta; parseError?: string; value?: unknown };

type MessageLike = Pick<
  BetaMessage,
  'model' | 'stop_reason' | 'stop_details' | 'usage' | 'content'
>;

export function metaOf(msg: MessageLike): CallMeta {
  const iterations = (msg.usage.iterations ?? []) as { type?: string }[];
  return {
    servedModel: msg.model,
    stopReason: msg.stop_reason,
    refusalCategory: msg.stop_details?.category ?? null,
    fallbackUsed:
      iterations.some((i) => i.type === 'fallback_message') ||
      msg.content.some((b) => (b as { type: string }).type === 'fallback'),
    inputTokens: msg.usage.input_tokens,
    cacheReadInputTokens: msg.usage.cache_read_input_tokens ?? 0,
    cacheCreationInputTokens: msg.usage.cache_creation_input_tokens ?? 0,
    outputTokens: msg.usage.output_tokens,
    inferenceGeo: msg.usage.inference_geo ?? null,
  };
}

/** Never parses partial output: only `end_turn` text is parsed (S07-DR-019). */
export function classify(msg: MessageLike, validate: (value: unknown) => boolean): Classified {
  const meta = metaOf(msg);
  switch (msg.stop_reason) {
    case 'refusal':
      return { kind: 'REFUSAL', meta };
    case 'max_tokens':
      return { kind: 'TRUNCATED', meta };
    case 'end_turn': {
      const text = msg.content
        .filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text')
        .map((b) => b.text)
        .join('');
      try {
        const value: unknown = JSON.parse(text);
        return validate(value)
          ? { kind: 'OK', meta, value }
          : { kind: 'INVALID_OUTPUT', meta, parseError: 'SCHEMA' };
      } catch {
        return { kind: 'INVALID_OUTPUT', meta, parseError: 'JSON' };
      }
    }
    case 'stop_sequence':
    case 'tool_use':
    case 'pause_turn':
    case 'compaction':
    case 'model_context_window_exceeded':
    case null:
      return { kind: 'INVALID_OUTPUT', meta, parseError: `STOP_${String(msg.stop_reason)}` };
  }
}
