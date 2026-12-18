import type { z } from 'zod';
import type { Sha256 } from '../hash.js';
import type { Instant } from '../time.js';

/**
 * The AI provider port (S07 design §4.4, proposed canonical; judge-path plan §4 B1). Provider
 * neutral: the drafting pipeline asks for JSON that a Zod schema accepts and gets a typed result,
 * whatever model or host answers. Implementations SHALL NOT log `system`, `stableContext`,
 * `instruction` or any output content; `INVALID_OUTPUT.issues` carries paths and codes only.
 * `BAD_REQUEST` and `AUTH` are never retryable.
 */

export const AI_PROVIDER_KEYS = ['anthropic', 'forge-llm', 'ollama', 'fake'] as const;
export type AiProviderKey = (typeof AI_PROVIDER_KEYS)[number];

export const AI_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type AiEffort = (typeof AI_EFFORTS)[number];

/** A JSON Schema object, as `z.toJSONSchema` emits it. */
export type AiJsonSchema = Readonly<Record<string, unknown>>;

export type AiUsage = {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadInputTokens: number;
  readonly cacheCreationInputTokens: number;
};

export type AiCallMeta = {
  readonly requestedModel: string;
  readonly servedModel: string;
  readonly fallbackUsed: boolean;
  readonly requestId: string | null;
  readonly durationMs: number;
  readonly usage: AiUsage;
  /** Transport retries the adapter made inside this call (429, 5xx), when it counts them. */
  readonly sdkRetries: number | null;
};

/** A validation problem in a reply: where and which rule, never the offending value. */
export type AiOutputIssue = { readonly path: string; readonly code: string };

export type StructuredGenerationRequest<T> = {
  /** `DRAFTING` is the procedure drafter (AI-011); `EXTRACTION_PASS` the S07 passes. */
  readonly purpose: 'EXTRACTION_PASS' | 'DRAFTING';
  /** Frozen, versioned and hashed. */
  readonly system: { readonly id: string; readonly version: string; readonly text: string };
  /** Run-level context shared by the passes of one run (the source as data), or `null`. */
  readonly stableContext: string | null;
  /** The volatile part: the pass's instruction, sent last. */
  readonly instruction: string;
  readonly schema: {
    readonly id: string;
    readonly version: string;
    readonly zod: z.ZodType<T>;
    readonly jsonSchema: AiJsonSchema;
  };
  readonly effort: AiEffort;
  readonly maxOutputTokens: number;
  readonly timeoutMs: number;
  /**
   * One repair turn (S07 §5.6): the issues of the previous reply, paths and codes only. The
   * adapter tells the model to answer again against the same schema.
   */
  readonly repair?: { readonly issues: readonly AiOutputIssue[] };
  /** Correlation only; no tenant name, prompt or content. */
  readonly trace: {
    readonly tenantIdHash: string;
    readonly runId: string;
    readonly pass: string;
    readonly chunk: number;
    readonly correlationId: string;
  };
};

export type StructuredGenerationResult<T> =
  | { readonly kind: 'OK'; readonly value: T; readonly meta: AiCallMeta }
  | {
      readonly kind: 'REFUSAL';
      readonly category: string | null;
      readonly explanation: string | null;
      readonly meta: AiCallMeta;
    }
  /** The reply hit the output limit; the partial output is discarded, never parsed. */
  | { readonly kind: 'TRUNCATED'; readonly meta: AiCallMeta }
  | {
      readonly kind: 'INVALID_OUTPUT';
      readonly issues: readonly AiOutputIssue[];
      readonly outputHash: Sha256;
      readonly meta: AiCallMeta;
    };

export const AI_PROVIDER_ERROR_CODES = [
  'UNAVAILABLE',
  'RATE_LIMITED',
  'TIMEOUT',
  'AUTH',
  'BAD_REQUEST',
  'OVERLOADED',
] as const;
export type AiProviderErrorCode = (typeof AI_PROVIDER_ERROR_CODES)[number];

/** A provider call that produced no reply. The message is a fixed phrase, never content. */
export class AiProviderError extends Error {
  readonly code: AiProviderErrorCode;
  readonly retryable: boolean;
  readonly retryAfterMs: number | undefined;
  readonly requestId: string | undefined;

  constructor(
    code: AiProviderErrorCode,
    options: {
      readonly retryable?: boolean;
      readonly retryAfterMs?: number;
      readonly requestId?: string;
    } = {},
  ) {
    super(`AI provider call failed: ${code}`);
    this.name = 'AiProviderError';
    this.code = code;
    this.retryable =
      code === 'AUTH' || code === 'BAD_REQUEST' ? false : (options.retryable ?? true);
    this.retryAfterMs = options.retryAfterMs;
    this.requestId = options.requestId;
  }
}

export type AiProviderHealth = {
  readonly status: 'OK' | 'DEGRADED' | 'UNAVAILABLE';
  readonly checkedAt: Instant;
  readonly detail?: string;
};

/**
 * The part of an `AbortSignal` the port names (contracts is pure and has no DOM types); callers
 * pass the platform signal, which adapters hand to their transport.
 */
export type AiAbortSignal = { readonly aborted: boolean };

export type AiProvider = {
  readonly key: AiProviderKey;
  /** The model the provider asks for, as configured; recorded on runs. */
  readonly model: string;
  generateStructured<T>(
    req: StructuredGenerationRequest<T>,
    signal: AiAbortSignal,
  ): Promise<StructuredGenerationResult<T>>;
  health(): Promise<AiProviderHealth>;
};
