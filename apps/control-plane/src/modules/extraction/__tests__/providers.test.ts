import { AiProviderError } from '@procedureos/contracts';
import type { StructuredGenerationRequest } from '@procedureos/contracts';
import { Secret } from '@procedureos/kernel';
import { parsePdl } from '@procedureos/pdl';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { RecordedProvider, parseRecording } from '../eval/recorded-provider.js';
import { readModelReply } from '../infra/model-reply.js';
import type { FetchLike } from '../infra/ollama-provider.js';
import { OllamaProvider, isOllamaCloud } from '../infra/ollama-provider.js';

const Schema = z.object({ items: z.array(z.object({ key: z.string().max(10) })).max(5) });
const KEY = 'test-key-not-real-0001';

function request(extra: Partial<StructuredGenerationRequest<unknown>> = {}) {
  return {
    purpose: 'DRAFTING',
    system: { id: 'drafter.system', version: '1', text: 'SYSTEM TEXT' },
    stableContext: 'DATA BLOCK',
    instruction: 'TASK',
    schema: { id: 's', version: '1', zod: Schema, jsonSchema: { type: 'object' } },
    effort: 'medium',
    maxOutputTokens: 100,
    timeoutMs: 5_000,
    trace: {
      tenantIdHash: 'h',
      runId: 'r',
      pass: 'OUTLINE:drafter.outline@1',
      chunk: 0,
      correlationId: 'c',
    },
    ...extra,
  } as StructuredGenerationRequest<z.output<typeof Schema>>;
}

function jsonOf(text: string): unknown {
  const parsed = parsePdl(text, { format: 'json' });
  return parsed.ok ? parsed.value : null;
}

type Sent = { url: string; headers: Record<string, string>; body: Record<string, unknown> };

function fakeFetch(
  replies: { status: number; body?: unknown; headers?: Record<string, string> }[],
) {
  const sent: Sent[] = [];
  const fetch: FetchLike = (url, init) => {
    sent.push({
      url,
      headers: init.headers,
      body:
        init.body === undefined
          ? {}
          : z.record(z.string(), z.unknown()).parse(structuredClone(jsonOf(init.body))),
    });
    const reply = replies.shift();
    if (reply === undefined) return Promise.reject(new TypeError('fetch failed'));
    return Promise.resolve({
      status: reply.status,
      headers: { get: (name: string) => reply.headers?.[name] ?? null },
      text: () => Promise.resolve(JSON.stringify(reply.body ?? {})),
    });
  };
  return { fetch, sent };
}

const chat = (content: string, extra: Record<string, unknown> = {}) => ({
  model: 'gpt-oss:120b',
  message: { role: 'assistant', content },
  done_reason: 'stop',
  prompt_eval_count: 120,
  eval_count: 30,
  ...extra,
});

function provider(fetch: FetchLike, host = 'https://ollama.com') {
  const sleeps: number[] = [];
  const p = new OllamaProvider({
    host,
    apiKey: new Secret(KEY),
    model: 'gpt-oss:120b',
    fetch,
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
    monotonicMs: () => 0,
  });
  return { p, sleeps };
}

describe('reading model replies', () => {
  it('takes the JSON object out of fences and prose, and checks it', () => {
    const ok = readModelReply('Sure!\n```json\n{"items":[{"key":"a"}]}\n```', Schema);
    expect(ok).toEqual({ ok: true, value: { items: [{ key: 'a' }] } });
    const bad = readModelReply('{"items":[{"key":["private"]}]}', Schema);
    expect(bad).toMatchObject({
      ok: false,
      issues: [{ path: '/items/0/key', code: 'INVALID_TYPE' }],
      outputHash: expect.stringMatching(/^sha256:/) as unknown,
    });
    expect(JSON.stringify(bad)).not.toContain('private');
    expect(readModelReply('no json here', Schema)).toMatchObject({
      ok: false,
      issues: [{ code: 'NOT_JSON' }],
    });
  });

  it('cuts text over its limit instead of rejecting the reply, but never drops list entries', () => {
    const Limits = z.object({
      quote: z.string().max(20),
      key: z.string().regex(/^[a-z][a-zA-Z0-9]{0,47}$/),
      stepKey: z.string().regex(/^[a-z][a-zA-Z0-9]{0,47}$/),
      refs: z.array(z.string()).max(1),
    });
    const key = 'k'.repeat(60);
    const reply = { quote: 'the report must be of the drawing', key, stepKey: key, refs: ['a'] };
    expect(readModelReply(JSON.stringify(reply), Limits)).toEqual({
      ok: true,
      value: {
        quote: 'the report must be',
        key: 'k'.repeat(48),
        stepKey: 'k'.repeat(48),
        refs: ['a'],
      },
    });
    const bad = [
      { ...reply, refs: ['a', 'b'] },
      { ...reply, key: 'Not a key' },
    ];
    for (const value of bad) {
      expect(readModelReply(JSON.stringify(value), Limits).ok).toBe(false);
    }
  });
});

describe('the Ollama provider', () => {
  it('posts a non-streamed chat with the key as bearer and the schema in the prompt only (cloud)', async () => {
    const { fetch, sent } = fakeFetch([{ status: 200, body: chat('{"items":[]}') }]);
    const result = await provider(fetch).p.generateStructured(request(), { aborted: false });
    expect(result).toMatchObject({
      kind: 'OK',
      value: { items: [] },
      meta: { usage: { inputTokens: 120, outputTokens: 30 } },
    });
    expect(sent[0]?.url).toBe('https://ollama.com/api/chat');
    expect(sent[0]?.headers['authorization']).toBe(`Bearer ${KEY}`);
    expect(sent[0]?.body).toMatchObject({
      model: 'gpt-oss:120b',
      stream: false,
      options: { temperature: 0, num_predict: 100 },
      messages: [
        { role: 'system', content: 'SYSTEM TEXT' },
        { role: 'user', content: 'DATA BLOCK\n\nTASK' },
      ],
    });
    expect(sent[0]?.body['format']).toBeUndefined();
    expect(isOllamaCloud('https://ollama.com')).toBe(true);
    expect(isOllamaCloud('http://localhost:11434')).toBe(false);
  });

  it('passes the schema as format to a self-hosted Ollama and adds the repair note', async () => {
    const { fetch, sent } = fakeFetch([{ status: 200, body: chat('{"items":[]}') }]);
    await provider(fetch, 'http://localhost:11434/').p.generateStructured(
      request({ repair: { issues: [{ path: '/items', code: 'INVALID_TYPE' }] } }),
      { aborted: false },
    );
    expect(sent[0]?.url).toBe('http://localhost:11434/api/chat');
    expect(sent[0]?.body['format']).toEqual({ type: 'object' });
    const user = (sent[0]?.body['messages'] as { content: string }[])[1]?.content ?? '';
    expect(user).toContain('- /items: INVALID_TYPE');
  });

  it('retries 429 and 5xx with bounded backoff, honouring Retry-After', async () => {
    const { fetch, sent } = fakeFetch([
      { status: 429, headers: { 'retry-after': '3' } },
      { status: 502 },
      { status: 200, body: chat('{"items":[]}') },
    ]);
    const { p, sleeps } = provider(fetch);
    const result = await p.generateStructured(request(), { aborted: false });
    expect(result.kind).toBe('OK');
    expect(result.meta.sdkRetries).toBe(2);
    expect(sent).toHaveLength(3);
    expect(sleeps).toEqual([3000, 2000]);
  });

  it('fails without retrying on 401 and 400, and after the retries on 503', async () => {
    const auth = fakeFetch([{ status: 401 }, { status: 200 }]);
    const failure = await provider(auth.fetch)
      .p.generateStructured(request(), { aborted: false })
      .catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(AiProviderError);
    expect((failure as AiProviderError).code).toBe('AUTH');
    expect((failure as Error).message).not.toContain(KEY);
    expect(auth.sent).toHaveLength(1);
    const bad = fakeFetch([{ status: 404 }]);
    await expect(
      provider(bad.fetch).p.generateStructured(request(), { aborted: false }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    const busy = fakeFetch([{ status: 503 }, { status: 503 }, { status: 503 }]);
    await expect(
      provider(busy.fetch).p.generateStructured(request(), { aborted: false }),
    ).rejects.toMatchObject({ code: 'OVERLOADED' });
    expect(busy.sent).toHaveLength(3);
    const down = fakeFetch([]);
    await expect(
      provider(down.fetch).p.generateStructured(request(), { aborted: false }),
    ).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  });

  it('reports a reply cut at the output limit as truncated, and a bad one as invalid', async () => {
    const cut = fakeFetch([{ status: 200, body: chat('{"items":[', { done_reason: 'length' }) }]);
    expect(
      (await provider(cut.fetch).p.generateStructured(request(), { aborted: false })).kind,
    ).toBe('TRUNCATED');
    const wrong = fakeFetch([{ status: 200, body: chat('{"items":"nope"}') }]);
    const result = await provider(wrong.fetch).p.generateStructured(request(), { aborted: false });
    expect(result).toMatchObject({
      kind: 'INVALID_OUTPUT',
      issues: [{ path: '/items', code: 'INVALID_TYPE' }],
    });
  });

  it('lists the host models for health', async () => {
    const { fetch, sent } = fakeFetch([
      { status: 200, body: { models: [{ name: 'gpt-oss:120b' }] } },
    ]);
    expect((await provider(fetch).p.health()).status).toBe('OK');
    expect(sent[0]?.url).toBe('https://ollama.com/api/tags');
  });
});

describe('the recorded provider', () => {
  it('replays calls per pass through the same reply reader', async () => {
    const recorded = new RecordedProvider(
      parseRecording(
        JSON.stringify({
          synthetic: true,
          note: 'test',
          model: 'recorded:test',
          calls: [
            {
              pass: 'OUTLINE',
              content: '```json\n{"items":[{"key":"a"}]}\n```',
              usage: { input: 1, output: 2 },
              durationMs: 5,
            },
            { pass: 'OUTLINE', truncated: true, usage: { input: 1, output: 2 }, durationMs: 5 },
            {
              pass: 'OUTLINE',
              error: 'RATE_LIMITED',
              usage: { input: 0, output: 0 },
              durationMs: 0,
            },
          ],
        }),
      ),
    );
    expect(await recorded.generateStructured(request(), { aborted: false })).toMatchObject({
      kind: 'OK',
      value: { items: [{ key: 'a' }] },
    });
    expect((await recorded.generateStructured(request(), { aborted: false })).kind).toBe(
      'TRUNCATED',
    );
    await expect(recorded.generateStructured(request(), { aborted: false })).rejects.toMatchObject({
      code: 'RATE_LIMITED',
    });
    await expect(recorded.generateStructured(request(), { aborted: false })).rejects.toMatchObject({
      code: 'UNAVAILABLE',
    });
    expect(recorded.requests).toHaveLength(4);
    expect(() => parseRecording('{"synthetic":false}')).toThrow();
  });
});
