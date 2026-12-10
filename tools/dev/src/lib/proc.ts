import { spawnSync } from 'node:child_process';
import { repoRoot } from './fs.js';

export type RunResult = { ok: boolean; status: number | null; stdout: string; stderr: string };

/** Runs a command without a shell (arguments are never interpolated into a shell string). */
export function run(
  cmd: string,
  args: string[],
  opts: { cwd?: string; inherit?: boolean } = {},
): RunResult {
  const res = spawnSync(cmd, args, {
    cwd: opts.cwd ?? repoRoot,
    encoding: 'utf8',
    stdio: opts.inherit === true ? 'inherit' : 'pipe',
  });
  return {
    ok: res.status === 0,
    status: res.status,
    stdout: typeof res.stdout === 'string' ? res.stdout : '',
    stderr: typeof res.stderr === 'string' ? res.stderr : (res.error?.message ?? ''),
  };
}
