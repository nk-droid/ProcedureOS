import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { isMain, read, repoRoot } from './lib/fs.js';

/**
 * `pnpm pr-refs` (T01-007, S01-DR-022, design §5.2): Conventional Commit PR titles; feat/fix/perf
 * PRs need `Refs:` with ≥1 task ID and ≥1 requirement ID. From 16 Dec, a PR that ticks DONE for a
 * task whose spec still has OPEN verify flags fails.
 */
export const TITLE =
  /^(feat|fix|perf|refactor|test|docs|build|ci|chore|revert)(\([a-z0-9-]+\))?!?: .{5,100}$/;
const TASK = /^T\d{2}-\d{3}$/;
const REQUIREMENT =
  /^(S\d{2}-DR-\d{3}|S\d{2}-AC-\d{3}|[A-Z]{2,5}-\d{3}|NFR-[A-Z]+-\d{3}|INV-\d{2}|ACC-\d{3}|D-\d{2}|IF-\d{2}[a-z]?)$/;
export const DONE_GATE_FROM = Date.parse('2026-12-16T08:00:00.000Z');

export type PrInput = { title: string; body: string };
export type RefsResult = { ok: boolean; errors: string[]; tasks: string[] };

/**
 * @param openFlagTasks task IDs whose tasks.md section still contains an OPEN [VERIFY] flag.
 */
export function checkPr(
  pr: PrInput,
  now: number,
  openFlagTasks: ReadonlySet<string> = new Set(),
): RefsResult {
  const errors: string[] = [];
  if (!TITLE.test(pr.title)) {
    errors.push(
      `PR title must be a Conventional Commit "type(scope): subject" (5–100 chars): "${pr.title}"`,
    );
  }
  const type = /^([a-z]+)/.exec(pr.title)?.[1] ?? '';
  const refs = pr.body
    .split('\n')
    .map((l) => /^Refs:\s*(.+)$/.exec(l.trim())?.[1])
    .filter((v): v is string => v !== undefined)
    .flatMap((v) => v.split(/[\s,]+/))
    .filter((v) => v.length > 0);
  const tasks = refs.filter((r) => TASK.test(r));
  if (['feat', 'fix', 'perf'].includes(type)) {
    if (tasks.length === 0)
      errors.push('feat/fix/perf PRs need a "Refs:" line with at least one task ID (Txx-nnn)');
    if (!refs.some((r) => REQUIREMENT.test(r))) {
      errors.push(
        'feat/fix/perf PRs need a "Refs:" line with at least one requirement ID (SRS ID or Sxx-DR-nnn)',
      );
    }
  }
  if (now >= DONE_GATE_FROM && /- \[x\] .*\bDONE\b/i.test(pr.body)) {
    for (const t of tasks) {
      if (openFlagTasks.has(t))
        errors.push(`${t} marked DONE while its task section still has OPEN [VERIFY] flags`);
    }
  }
  return { ok: errors.length === 0, errors, tasks };
}

function openFlagTasksFromRegister(): Set<string> {
  const file = join(repoRoot, 'docs/ADR/spikes/verify-register.yaml');
  if (!existsSync(file)) return new Set();
  const reg = parse(read(file)) as {
    entries?: { file: string; section: string; status: string }[];
  };
  return new Set(
    (reg.entries ?? [])
      .filter((e) => e.status === 'OPEN' && e.file.endsWith('tasks.md'))
      .map((e) => /^(T\d{2}-\d{3})\b/.exec(e.section)?.[1])
      .filter((t): t is string => t !== undefined),
  );
}

function main(): number {
  const eventPath = process.env['GITHUB_EVENT_PATH'];
  if (eventPath === undefined || !existsSync(eventPath)) {
    console.log('pr-refs: no pull_request event (GITHUB_EVENT_PATH unset); skipping');
    return 0;
  }
  const event = JSON.parse(read(eventPath)) as {
    pull_request?: { title?: string; body?: string | null };
  };
  if (event.pull_request === undefined) {
    console.log('pr-refs: event is not a pull_request; skipping');
    return 0;
  }
  const result = checkPr(
    { title: event.pull_request.title ?? '', body: event.pull_request.body ?? '' },
    Date.now(),
    openFlagTasksFromRegister(),
  );
  for (const e of result.errors) console.log(`ERROR ${e}`);
  console.log(`pr-refs: ${result.ok ? 'ok' : 'failed'}`);
  return result.ok ? 0 : 1;
}

if (isMain(import.meta.url)) process.exit(main());
