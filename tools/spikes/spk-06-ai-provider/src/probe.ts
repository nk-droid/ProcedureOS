import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import Anthropic from '@anthropic-ai/sdk';
import { classify } from './classify.js';
import { PASS_INSTRUCTIONS, renderCorpus, SYSTEM_PROMPT, SYSTEM_PROMPT_VERSION } from './corpus.js';
import { approvalError, FULL_PLAN, percentile, plannedRequests, totalPlanned } from './plan.js';
import type { Effort, Mode } from './plan.js';
import { ALL_SCHEMAS, PASS_KEYS, schemaStats, wireSchema } from './schemas.js';
import type { PassKey, SchemaKey } from './schemas.js';

/**
 * SPK-06 probe (T07-001). Default command `plan` makes no network calls. Live modes send billed
 * requests and run only with `--approved-requests <n>` equal to the planned count; credentials
 * come from the environment (ANTHROPIC_API_KEY) or an `ant auth login` profile.
 *
 *   pnpm --filter @procedureos/spike-spk06 probe plan
 *   pnpm --filter @procedureos/spike-spk06 probe schemas --approved-requests 7
 *   pnpm --filter @procedureos/spike-spk06 probe runs --runs 10 --effort high --approved-requests 60
 */
const MODEL = 'claude-opus-5-5';
const SDK_VERSION = '1.19.0';
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../../../..');

type CallRecord = {
  mode: Mode;
  run: number;
  pass: PassKey | 'COMBINED';
  schema: SchemaKey;
  effort: Effort;
  maxTokens: number;
  durationMs: number;
  kind: string;
  parseError?: string;
  apiError?: { status: number | undefined; message: string };
  servedModel?: string;
  stopReason?: string | null;
  refusalCategory?: string | null;
  fallbackUsed?: boolean;
  inputTokens?: number;
  cacheReadInputTokens?: number;
  cacheCreationInputTokens?: number;
  outputTokens?: number;
  inferenceGeo?: string | null;
};

async function call(
  client: Anthropic,
  args: {
    mode: Mode;
    run: number;
    pass: PassKey | 'COMBINED';
    schema: SchemaKey;
    effort: Effort;
    maxTokens: number;
    instruction: string;
  },
): Promise<{ record: CallRecord; value: unknown }> {
  const started = performance.now();
  const base = {
    mode: args.mode,
    run: args.run,
    pass: args.pass,
    schema: args.schema,
    effort: args.effort,
    maxTokens: args.maxTokens,
  };
  try {
    const stream = client.beta.messages.stream({
      model: MODEL,
      max_tokens: args.maxTokens,
      thinking: { type: 'adaptive' },
      output_config: {
        effort: args.effort,
        format: { type: 'json_schema', schema: wireSchema(args.schema) },
      },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: [{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: renderCorpus(), cache_control: { type: 'ephemeral' } },
            { type: 'text', text: args.instruction },
          ],
        },
      ],
    });
    const msg = await stream.finalMessage();
    const result = classify(msg, (v) => ALL_SCHEMAS[args.schema].safeParse(v).success);
    return {
      record: {
        ...base,
        durationMs: Math.round(performance.now() - started),
        kind: result.kind,
        ...(result.parseError === undefined ? {} : { parseError: result.parseError }),
        ...result.meta,
      },
      value: result.value,
    };
  } catch (error) {
    if (error instanceof Anthropic.APIError) {
      return {
        record: {
          ...base,
          durationMs: Math.round(performance.now() - started),
          kind: 'API_ERROR',
          apiError: {
            status: typeof error.status === 'number' ? error.status : undefined,
            message: error.message.slice(0, 500),
          },
        },
        value: undefined,
      };
    }
    throw error;
  }
}

function priorsFrom(outline: unknown): string {
  const steps =
    (outline as { steps?: { localKey?: string; title?: string }[] } | undefined)?.steps ?? [];
  if (steps.length === 0) return '';
  return `\nKnown step keys from the OUTLINE pass: ${steps.map((s) => `${s.localKey ?? '?'} (${s.title ?? ''})`).join('; ')}`;
}

async function runMode(
  client: Anthropic,
  mode: Mode,
  runs: number,
  effort: Effort,
): Promise<CallRecord[]> {
  const records: CallRecord[] = [];
  if (mode === 'schemas') {
    for (const key of [...PASS_KEYS, 'COMBINED'] as const) {
      const instruction =
        key === 'COMBINED'
          ? `${PASS_INSTRUCTIONS['OUTLINE'] ?? ''} Set "pass" to OUTLINE and every other field to null.`
          : (PASS_INSTRUCTIONS[key] ?? '');
      records.push(
        (
          await call(client, {
            mode,
            run: 1,
            pass: key === 'COMBINED' ? 'COMBINED' : key,
            schema: key,
            effort,
            maxTokens: 64_000,
            instruction,
          })
        ).record,
      );
    }
    return records;
  }
  if (mode === 'truncation') {
    records.push(
      (
        await call(client, {
          mode,
          run: 1,
          pass: 'OUTLINE',
          schema: 'OUTLINE',
          effort,
          maxTokens: 1_024,
          instruction: PASS_INSTRUCTIONS['OUTLINE'] ?? '',
        })
      ).record,
    );
    return records;
  }
  for (let run = 1; run <= runs; run++) {
    let outline: unknown;
    // Sequential passes (S07 runs up to 2 in parallel) so cache reads per pass are attributable.
    for (const pass of PASS_KEYS) {
      const instruction = `${PASS_INSTRUCTIONS[pass] ?? ''}${pass === 'OUTLINE' ? '' : priorsFrom(outline)}${
        mode === 'combined'
          ? `\nUse the COMBINED schema: set "pass" to ${pass}, fill only the field for this pass and set the others to null.`
          : ''
      }`;
      const { record, value } = await call(client, {
        mode,
        run,
        pass,
        schema: mode === 'combined' ? 'COMBINED' : pass,
        effort,
        maxTokens: 64_000,
        instruction,
      });
      if (pass === 'OUTLINE')
        outline =
          mode === 'combined' ? (value as { outline?: unknown } | undefined)?.outline : value;
      records.push(record);
      console.log(
        `run ${String(run)} ${pass}: ${record.kind} ${String(record.durationMs)} ms cache_read=${String(record.cacheReadInputTokens ?? 0)}`,
      );
    }
  }
  return records;
}

function summarize(records: CallRecord[]): Record<string, unknown> {
  const byRun = new Map<number, number>();
  for (const r of records) byRun.set(r.run, (byRun.get(r.run) ?? 0) + r.durationMs);
  const perPass = Object.fromEntries(
    [...new Set(records.map((r) => r.pass))].map((pass) => {
      const rs = records.filter((r) => r.pass === pass);
      const d = rs.map((r) => r.durationMs);
      return [
        pass,
        {
          calls: rs.length,
          p50Ms: percentile(d, 50),
          p95Ms: percentile(d, 95),
          cacheReadCalls: rs.filter((r) => (r.cacheReadInputTokens ?? 0) > 0).length,
          kinds: rs.map((r) => r.kind),
        },
      ];
    }),
  );
  const runTotals = [...byRun.values()];
  return {
    calls: records.length,
    runP50Ms: percentile(runTotals, 50),
    runP95Ms: percentile(runTotals, 95),
    perPass,
    stopReasons: [...new Set(records.map((r) => r.stopReason ?? r.kind))],
    servedModels: [...new Set(records.map((r) => r.servedModel).filter(Boolean))],
    fallbackCalls: records.filter((r) => r.fallbackUsed === true).length,
  };
}

function printPlan(): void {
  console.log(
    `SPK-06 plan (model ${MODEL}, SDK ${SDK_VERSION}, system ${SYSTEM_PROMPT_VERSION}, corpus SYNTHETIC)`,
  );
  for (const s of FULL_PLAN) {
    console.log(
      `  ${s.mode.padEnd(10)} runs=${String(s.runs).padEnd(3)} effort=${s.effort.padEnd(6)} requests=${String(plannedRequests(s)).padEnd(4)} ${s.questions.join(',')}`,
    );
  }
  console.log(`  total billed requests if every step runs: ${String(totalPlanned())}`);
  console.log('  Q08, Q09: documentation review, no requests');
  console.log('Wire schemas (Q01 sizes):');
  for (const key of [...PASS_KEYS, 'COMBINED'] as const) {
    const st = schemaStats(wireSchema(key));
    console.log(
      `  ${key.padEnd(15)} ${String(st.bytes).padStart(6)} bytes, ${String(st.objects)} objects, depth ${String(st.maxDepth)}, ${String(st.enums)} enums`,
    );
  }
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      runs: { type: 'string', default: '1' },
      effort: { type: 'string', default: 'high' },
      'approved-requests': { type: 'string' },
    },
  });
  const mode = (positionals[0] ?? 'plan') as Mode | 'plan';
  if (mode === 'plan') {
    printPlan();
    return 0;
  }
  if (!['schemas', 'runs', 'combined', 'truncation'].includes(mode)) {
    console.error(`unknown mode ${mode}`);
    return 2;
  }
  const runs = Number(values.runs);
  const effort = values.effort as Effort;
  const planned = plannedRequests({ mode, runs });
  const approved =
    values['approved-requests'] === undefined ? undefined : Number(values['approved-requests']);
  const refusal = approvalError(planned, approved);
  if (refusal !== null) {
    console.error(`refusing to send billed requests: ${refusal}`);
    return 2;
  }
  const client = new Anthropic({ maxRetries: 2, timeout: 300_000 });
  const startedAt = new Date().toISOString();
  const records = await runMode(client, mode, runs, effort);
  const day = startedAt.slice(0, 10).replace(/-/g, '');
  const dir = join(repoRoot, 'docs/ADR/spikes/evidence/SPK-06');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${day}-${mode}-${effort}-${String(runs)}runs.json`);
  const summary = summarize(records);
  writeFileSync(
    file,
    `${JSON.stringify({ spike: 'SPK-06', label: 'ENGINEERING_BENCHMARK', corpus: 'SYNTHETIC SOP-NS-QA-014 r1.0', model: MODEL, sdk: SDK_VERSION, systemPrompt: SYSTEM_PROMPT_VERSION, mode, runs, effort, startedAt, summary, calls: records }, null, 2)}\n`,
  );
  console.log(JSON.stringify(summary, null, 2));
  console.log(`evidence: ${file.replace(`${repoRoot}/`, '')}`);
  return 0;
}

process.exit(await main(process.argv.slice(2)));
