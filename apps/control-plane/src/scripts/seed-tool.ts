import type { SeedInvoker, SeedStepLike } from './seed-demo.js';

/** The slice of `tools/seed` the runner uses (`src/procedureos/plan.ts`). */
export type SeedPlan = { steps: (SeedStepLike & { guard: unknown })[]; unbound: string[] };
export type SeedStepResult = { id: string; status: string; detail?: string };
export type SeedTool = {
  buildPlan(
    files: unknown,
    options: { profile: string; accounts: Record<string, string> },
  ): SeedPlan;
  runPlan(plan: SeedPlan, invoker: SeedInvoker): Promise<SeedStepResult[]>;
  SEED_COMMANDS: readonly string[];
  /** The fixture files of the repository, as `buildPlan` reads them. */
  files: unknown;
};

/**
 * The seed tool is a dev tool in the workspace, not part of the service build: it is loaded at
 * run time by path (so the service's type-check and build never reach into `tools/`), and runs
 * under `tsx`.
 */
export async function loadSeedTool(): Promise<SeedTool> {
  const base = new URL('../../../../tools/seed/src/', import.meta.url).href;
  const plan = (await import(`${base}procedureos/plan.ts`)) as Omit<SeedTool, 'files'>;
  const load = (await import(`${base}validate/load.ts`)) as {
    loadContentFiles(root: string): unknown;
  };
  const paths = (await import(`${base}paths.ts`)) as { repoRoot: string };
  return { ...plan, files: load.loadContentFiles(paths.repoRoot) };
}
