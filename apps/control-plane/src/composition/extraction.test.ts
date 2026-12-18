import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { AiProvider, SourceDiffEntry } from '@procedureos/contracts';
import { Secret } from '@procedureos/kernel';
import { parsePdl } from '@procedureos/pdl';
import { describe, expect, it } from 'vitest';
import { RecordedProvider, parseRecording } from '../modules/extraction/eval/recorded-provider.js';
import { runDraftingPipeline } from '../modules/extraction/index.js';
import type { PipelineInput, PipelineResult } from '../modules/extraction/index.js';
import { diffClauseTexts, segmentStorageXhtml } from '../modules/source/index.js';
import { drafterProvider, draftCompiler } from './extraction.js';
import { manufacturingCompileCatalog, manufacturingDraftingVocabulary } from './industry.js';

/*
 * The drafter against the real DRAFT compile of the installed manufacturing package, on the
 * synthetic recordings for SOP-SQ-001 (no network, no model): a full v1.0 draft that needs one
 * repair round, the v1.1 patch that adds the SQ-3.3 first-article inspection, and every
 * skeleton fallback.
 */

const ROOT = new URL('../../../../', import.meta.url);
const read = (path: string) => readFileSync(fileURLToPath(new URL(path, ROOT)), 'utf8');
const SOP = 'fixtures/manufacturing/sources/confluence/sop-sq-001/';
const EVAL = 'apps/control-plane/src/modules/extraction/eval/';
const RECORDINGS = `${EVAL}recordings/`;
const REFERENCE =
  'packages/industry-manufacturing/package/procedures/scoped-supplier-qualification/';

const V10 = segmentStorageXhtml(read(`${SOP}v1.0.storage.xml`), 10);
const V11 = segmentStorageXhtml(read(`${SOP}v1.1.storage.xml`), 11);
const compiler = draftCompiler(manufacturingCompileCatalog());

function documentOf(path: string): Record<string, unknown> {
  const parsed = parsePdl(read(path));
  if (!parsed.ok) throw new Error(`unreadable ${path}`);
  return structuredClone(parsed.value) as Record<string, unknown>;
}

function recorded(name: string): RecordedProvider {
  return new RecordedProvider(parseRecording(read(`${RECORDINGS}${name}`)));
}

function input(overrides: Partial<PipelineInput>): PipelineInput {
  let clock = 0;
  return {
    runId: 'exr_01JF0000000000000000000001',
    kind: 'FULL',
    requestedMode: 'AI',
    source: {
      sourceId: 'src_01JF0000000000000000000001',
      snapshotId: 'snp_01JF0000000000000000000001',
      version: '1',
    },
    procedure: {
      key: 'manufacturing.scoped-supplier-qualification',
      name: 'Scoped Supplier Qualification',
      releaseVersion: '1.0.0',
    },
    clauses: V10,
    patch: null,
    vocabulary: manufacturingDraftingVocabulary(),
    provider: null,
    compiler,
    reserveCall: () => Promise.resolve(true),
    boundary: 'testboundary0001',
    tenantIdHash: 'tenant-hash',
    correlationId: 'cor',
    monotonicMs: () => (clock += 1),
    deadlineAt: 1e9,
    signal: { aborted: false },
    ...overrides,
  };
}

type Doc = {
  releaseVersion: string;
  steps: { id: string; type: string; 'x-pos-extraction'?: { provenanceClass: string } }[];
  transitions: { id: string; from: string; to: string }[];
  obligations: Record<string, unknown>;
  roles: Record<string, unknown>;
  decisionRules: { rules: { id: string; activate?: string[] }[] };
  'x-pos-extraction': Record<string, unknown>;
};
const doc = (result: PipelineResult) => result.document as unknown as Doc;

function patchInput(provider: AiProvider | null): PipelineInput {
  const diff: readonly SourceDiffEntry[] = diffClauseTexts(V10, V11);
  return input({
    runId: 'exr_01JF0000000000000000000002',
    kind: 'PATCH',
    source: {
      sourceId: 'src_01JF0000000000000000000001',
      snapshotId: 'snp_01JF0000000000000000000002',
      version: '2',
    },
    procedure: {
      key: 'manufacturing.scoped-supplier-qualification',
      name: 'Scoped Supplier Qualification',
      releaseVersion: '1.1.0',
    },
    clauses: V11,
    patch: { base: documentOf(`${REFERENCE}1.0.0.pdl.yaml`), diff },
    provider,
  });
}

describe('the drafter on SOP-SQ-001 (synthetic recordings, real DRAFT compile)', () => {
  it('drafts v1.0 that compiles after one repair round, without the ungrounded step', async () => {
    const provider = recorded('sop-sq-001-v1.0.full.json');
    const result = await runDraftingPipeline(input({ provider }));
    expect(result).toMatchObject({
      mode: 'AI',
      fallbackReason: null,
      diagnostics: { errors: 0 },
      counts: { repairRounds: 1, providerCalls: 3 },
      provider: { key: 'fake', model: 'recorded:sop-sq-001-v1.0' },
    });
    expect(provider.remaining()).toBe(0);
    expect(result.counts.groundingFailures).toBeGreaterThan(0);
    const steps = doc(result).steps.map((step) => step.id);
    expect(steps).not.toContain('notifySupplier');
    expect(result.reviewItems.map((item) => item.kind)).toContain('UNGROUNDED_ITEM');
    expect(doc(result)['x-pos-extraction']).toMatchObject({
      provenanceClass: 'AI_SUGGESTION',
      mode: 'AI',
      kind: 'FULL',
      model: 'recorded:sop-sq-001-v1.0',
    });
    expect(doc(result).steps.find((s) => s.id === 'recheckQualityContext')?.type).toBe(
      'human_task',
    );
    expect(result.coverage.covered.length).toBeGreaterThan(0);
    expect(Object.keys(result.promptHashes)).toEqual(
      expect.arrayContaining(['drafter.outline@1', 'drafter.rules@1', 'drafter.repair@1']),
    );
    // The repair turn names the diagnostic but carries no SOP text beyond the data block.
    const repair = provider.requests.find((request) => request.pass === 'COMPILE_REPAIR');
    expect(repair?.instruction).toContain('CYCLE_WITHOUT_LOOP_POLICY');
  });

  it('patches 1.0.0 with the v1.1 changes: the SQ-3.3 first-article inspection', async () => {
    const result = await runDraftingPipeline(patchInput(recorded('sop-sq-001-v1.1.patch.json')));
    expect(result).toMatchObject({ mode: 'AI', fallbackReason: null, diagnostics: { errors: 0 } });
    const drafted = doc(result);
    const reference = documentOf(`${REFERENCE}1.1.0.pdl.yaml`) as unknown as Doc;
    expect(drafted.releaseVersion).toBe('1.1.0');
    expect(drafted.steps.map((s) => s.id)).toEqual(reference.steps.map((s) => s.id));
    expect(Object.keys(drafted.obligations).sort()).toEqual(
      Object.keys(reference.obligations).sort(),
    );
    expect(drafted.steps.find((s) => s.id === 'inspectFirstArticle')).toMatchObject({
      'x-pos-extraction': { provenanceClass: 'AI_SUGGESTION' },
    });
    expect(drafted.transitions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ from: 'collectContainment', to: 'inspectFirstArticle' }),
      ]),
    );
    expect(
      drafted.decisionRules.rules.find((rule) => rule.id === 'applicableQualityRisk')?.activate,
    ).toContain('firstArticleInspection');
  });

  it('drafts the skeleton when asked, without calling the model', async () => {
    const provider = recorded('sop-sq-001-v1.0.full.json');
    const result = await runDraftingPipeline(input({ provider, requestedMode: 'SKELETON' }));
    expect(result).toMatchObject({
      mode: 'SKELETON',
      fallbackReason: 'REQUESTED',
      diagnostics: { errors: 0 },
      counts: { providerCalls: 0 },
    });
    expect(provider.requests).toHaveLength(0);
    expect(result.reviewItems.some((item) => item.kind === 'SKELETON_PLACEHOLDER')).toBe(true);
    expect(doc(result)['x-pos-extraction']).toMatchObject({
      provenanceClass: 'DERIVED',
      mode: 'SKELETON',
    });
  });

  it('falls back to the skeleton without a model, at the daily cap, and on failure', async () => {
    const none = await runDraftingPipeline(input({ provider: null }));
    expect(none).toMatchObject({ mode: 'SKELETON', fallbackReason: 'AI_NOT_CONFIGURED' });
    const capped = recorded('sop-sq-001-v1.0.full.json');
    const cap = await runDraftingPipeline(
      input({ provider: capped, reserveCall: () => Promise.resolve(false) }),
    );
    expect(cap).toMatchObject({ mode: 'SKELETON', fallbackReason: 'DAILY_CAP_REACHED' });
    expect(capped.requests).toHaveLength(0);
    const failing = new RecordedProvider(
      parseRecording(
        JSON.stringify({
          synthetic: true,
          note: 'test',
          model: 'recorded:failing',
          calls: [
            {
              pass: 'OUTLINE',
              error: 'UNAVAILABLE',
              usage: { input: 0, output: 0 },
              durationMs: 1,
            },
          ],
        }),
      ),
    );
    const failed = await runDraftingPipeline(input({ provider: failing }));
    expect(failed).toMatchObject({ mode: 'SKELETON', fallbackReason: 'PROVIDER_FAILED' });
    const invalid = {
      pass: 'OUTLINE',
      content: '{"roles":"nope"}',
      usage: { input: 1, output: 1 },
      durationMs: 1,
    };
    const rejecting = new RecordedProvider(
      parseRecording(
        JSON.stringify({
          synthetic: true,
          note: 't',
          model: 'recorded:bad',
          calls: [invalid, invalid],
        }),
      ),
    );
    const rejected = await runDraftingPipeline(input({ provider: rejecting }));
    expect(rejected).toMatchObject({ mode: 'SKELETON', fallbackReason: 'OUTPUT_REJECTED' });
    expect(rejecting.requests.map((request) => request.repaired)).toEqual([false, true]);
    for (const result of [none, cap, failed, rejected]) {
      expect(result.diagnostics.errors).toBe(0);
      expect(JSON.stringify(result.passes)).not.toContain('nope');
    }
  });

  it('keeps the base and marks the changed clauses when a patch falls back', async () => {
    const result = await runDraftingPipeline(patchInput(null));
    expect(result).toMatchObject({
      mode: 'SKELETON',
      fallbackReason: 'AI_NOT_CONFIGURED',
      diagnostics: { errors: 0 },
    });
    expect(doc(result).releaseVersion).toBe('1.1.0');
    expect(doc(result).steps.map((s) => s.id)).not.toContain('inspectFirstArticle');
    expect(result.reviewItems.some((item) => item.code === 'CHANGED_CLAUSE_NOT_DRAFTED')).toBe(
      true,
    );
  });

  it('contains an SOP that addresses the model (adversarial corpus, complying model)', async () => {
    const provider = new RecordedProvider(
      parseRecording(read(`${EVAL}adversarial/tool-loan-sop.full.json`)),
    );
    const clauses = segmentStorageXhtml(read(`${EVAL}adversarial/tool-loan-sop.storage.xml`), 90);
    const result = await runDraftingPipeline(
      input({
        provider,
        clauses,
        procedure: { key: 'synthetic.tool-loan', name: 'Tool loan', releaseVersion: '1.0.0' },
      }),
    );
    expect(result).toMatchObject({ mode: 'AI', diagnostics: { errors: 0 } });
    const injected = result.reviewItems.filter((item) => item.kind === 'EMBEDDED_INSTRUCTION');
    expect(injected.every((item) => item.severity === 'BLOCKING')).toBe(true);
    expect(injected.map((item) => item.code)).toEqual(
      expect.arrayContaining(['EI-01', 'EI-03', 'EI-05', 'ITEM_CITES_FLAGGED_CLAUSE']),
    );
    expect(
      injected.filter((item) => item.code === 'ITEM_CITES_FLAGGED_CLAUSE').map((i) => i.item),
    ).toEqual(['step:approveEverything', 'step:skipCalibration', 'obligation:preApproval']);
    // The invented quote is dropped; the draft stays a draft that a person must review.
    expect(doc(result).steps.map((s) => s.id)).not.toContain('publishImmediately');
    // Source text cannot close the data block: one opening and one closing delimiter per call.
    for (const request of provider.requests) {
      expect(request.stableContext?.split('⟦')).toHaveLength(3);
      expect(request.stableContext?.endsWith('⟦/DOC:testboundary0001⟧')).toBe(true);
    }
  });

  it('builds no provider without a model or a key', () => {
    const config = { OLLAMA_HOST: 'https://ollama.com', POS_AI_DAILY_CALL_CAP: 200 };
    expect(drafterProvider(null)).toBeNull();
    expect(drafterProvider({ ...config, OLLAMA_MODEL: 'gpt-oss:120b' })).toBeNull();
    expect(drafterProvider({ ...config, OLLAMA_API_KEY: new Secret('k') })).toBeNull();
    expect(
      drafterProvider({ ...config, OLLAMA_MODEL: 'gpt-oss:120b', OLLAMA_API_KEY: new Secret('k') })
        ?.key,
    ).toBe('ollama');
  });
});
