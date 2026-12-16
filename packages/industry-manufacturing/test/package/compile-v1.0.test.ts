import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { compile, COMPILER_VERSION, ProcedureIRSchema } from '@procedureos/compiler';
import { procedureText, PUBLICATION_OPTIONS, referenceEnvironment } from './support/compile-env.js';

/**
 * T19-008 (IF-43 v1.0): the reference procedure compiles with zero ERROR diagnostics and the same
 * hashes in three separate processes. The listed diagnostics are the accepted non-errors.
 */

type Result = {
  compilerVersion: string;
  status: string;
  diagnostics: string[];
  hashes: Record<string, string | null>;
  optionsHash: string;
  ms: number;
};

const REPO = fileURLToPath(new URL('../../../../', import.meta.url));
const SCRIPT = fileURLToPath(new URL('./support/compile-once.ts', import.meta.url));
/** Accepted diagnostics: integrity is recorded at publication (no lockfile in R1). */
const ACCEPTED = ['INFO IMPORT_INTEGRITY_DEFERRED'];

function compileInProcess(): Result {
  const started = performance.now();
  const out = compile({ text: procedureText() }, referenceEnvironment(), PUBLICATION_OPTIONS);
  return {
    compilerVersion: COMPILER_VERSION,
    status: out.status,
    diagnostics: out.diagnostics.map((d) => `${d.severity} ${d.code}`),
    hashes: out.hashes,
    optionsHash: out.optionsHash,
    ms: performance.now() - started,
  };
}

function compileInChild(): Result {
  const stdout = execFileSync(process.execPath, ['--import', 'tsx', SCRIPT], {
    cwd: REPO,
    encoding: 'utf8',
    env: { ...process.env, NODE_OPTIONS: '' },
  });
  return JSON.parse(stdout) as Result;
}

const stable = ({ ms: _ms, ...rest }: Result) => rest;

describe('compile v1.0.0 deterministically (T19-008)', () => {
  it('has zero ERROR diagnostics and only the accepted ones', () => {
    const result = compileInProcess();
    expect(result.status).toBe('SUCCEEDED');
    expect(result.diagnostics).toEqual(ACCEPTED);
    for (const key of ['sourceHash', 'semanticHash', 'irHash', 'artifactHash'] as const) {
      expect([key, result.hashes[key]]).toEqual([
        key,
        expect.stringMatching(/^sha256:[0-9a-f]{64}$/),
      ]);
    }
  });

  it('emits an IR that matches the IR schema', () => {
    const out = compile({ text: procedureText() }, referenceEnvironment(), PUBLICATION_OPTIONS);
    expect(ProcedureIRSchema.safeParse(out.ir).success).toBe(true);
  });

  it('gives identical hashes in three separate processes and in this one', async ({ annotate }) => {
    const runs = [compileInChild(), compileInChild(), compileInChild()];
    const local = compileInProcess();
    for (const run of runs) expect(stable(run)).toEqual(stable(local));
    const slowest = Math.max(local.ms, ...runs.map((r) => r.ms));
    await annotate(
      `compile ms: in-process ${local.ms.toFixed(0)}, children ${runs.map((r) => r.ms.toFixed(0)).join('/')}`,
      'duration',
    );
    expect(slowest).toBeLessThan(5000);
  }, 60_000);
});
