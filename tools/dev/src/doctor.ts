import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMain, read, repoRoot } from './lib/fs.js';
import { run } from './lib/proc.js';
import { ToolchainVersions } from './schemas.js';

/** `pnpm doctor [--forge]` (S01 design §2.5): environment checks with remediation hints. */
type Check = { name: string; status: 'PASS' | 'WARN' | 'FAIL'; detail: string; fix?: string };

export function requiredEnvKeys(example: string): string[] {
  return example
    .split('\n')
    .filter((l) => /#\s*required\b/.test(l) && /^[A-Z0-9_]+=/.test(l))
    .map((l) => l.split('=')[0] ?? '')
    .filter((k) => k !== '');
}

export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m?.[1] !== undefined) out[m[1]] = (m[2] ?? '').replace(/\s+#.*$/, '').trim();
  }
  return out;
}

function main(argv: string[]): number {
  const versions = ToolchainVersions.parse(
    JSON.parse(read(join(repoRoot, 'tools/dev/versions.json'))),
  );
  const checks: Check[] = [];
  const nodeOk = process.version === `v${versions.node}`;
  checks.push({
    name: 'node',
    status: nodeOk ? 'PASS' : process.version.startsWith('v22.') ? 'WARN' : 'FAIL',
    detail: `${process.version} (expected v${versions.node})`,
    fix: 'Run commands through pnpm (devEngines.runtime downloads Node 22) or `nvm use`.',
  });
  const pnpm = run('pnpm', ['--version']);
  checks.push({
    name: 'pnpm',
    status: pnpm.ok && pnpm.stdout.trim() === versions.pnpm ? 'PASS' : pnpm.ok ? 'WARN' : 'FAIL',
    detail: pnpm.ok ? pnpm.stdout.trim() : 'not found',
    fix: `Install pnpm ${versions.pnpm}.`,
  });
  const docker = run('docker', ['info', '--format', '{{.ServerVersion}}']);
  checks.push({
    name: 'docker',
    status: docker.ok ? 'PASS' : 'FAIL',
    detail: docker.ok ? `server ${docker.stdout.trim()}` : 'daemon not reachable',
    fix: 'Start Docker Desktop / the Docker daemon.',
  });
  if (docker.ok) {
    const ps = run('docker', ['compose', 'ps', '--format', '{{.Service}} {{.Health}}']);
    const unhealthy = ps.stdout
      .split('\n')
      .filter((l) => l.trim() !== '' && !l.endsWith('healthy'));
    const running = ps.stdout.trim() !== '';
    checks.push({
      name: 'compose',
      status: running && unhealthy.length === 0 ? 'PASS' : 'WARN',
      detail: running
        ? unhealthy.length === 0
          ? 'all services healthy'
          : `unhealthy: ${unhealthy.join(', ')}`
        : 'stack not running',
      fix: 'Run `pnpm dev:up`.',
    });
  }
  const example = read(join(repoRoot, '.env.example'));
  const localPath = join(repoRoot, '.env.local');
  if (!existsSync(localPath)) {
    checks.push({
      name: '.env.local',
      status: 'WARN',
      detail: 'missing',
      fix: 'cp .env.example .env.local',
    });
  } else {
    const local = parseEnvFile(readFileSync(localPath, 'utf8'));
    const missing = requiredEnvKeys(example).filter((k) => (local[k] ?? '') === '');
    checks.push({
      name: '.env.local',
      status: missing.length === 0 ? 'PASS' : 'FAIL',
      detail: missing.length === 0 ? 'required keys present' : `missing: ${missing.join(', ')}`,
      fix: 'Fill the keys marked `# required` in .env.example.',
    });
  }
  if (argv.includes('--forge')) {
    const forgeDir = join(repoRoot, 'apps/forge');
    const forge = run('pnpm', ['exec', 'forge', '--version'], { cwd: forgeDir });
    checks.push({
      name: 'forge cli',
      status: forge.ok ? (forge.stdout.includes(versions.forgeCli) ? 'PASS' : 'WARN') : 'FAIL',
      detail: forge.ok ? (forge.stdout.trim().split('\n').pop() ?? '') : 'not runnable',
      fix: 'pnpm install (apps/forge devDependency @forge/cli).',
    });
    const who = run('pnpm', ['exec', 'forge', 'whoami'], { cwd: forgeDir });
    checks.push({
      name: 'forge login',
      status: who.ok ? 'PASS' : 'FAIL',
      detail: who.ok ? 'logged in' : 'not logged in',
      fix: 'Run `pnpm --filter @procedureos/forge exec forge login` (Atlassian API token).',
    });
  }
  for (const c of checks) {
    console.log(
      `${c.status.padEnd(4)} ${c.name.padEnd(12)} ${c.detail}${c.status === 'PASS' || c.fix === undefined ? '' : `\n     → ${c.fix}`}`,
    );
  }
  return checks.some((c) => c.status === 'FAIL') ? 1 : 0;
}

if (isMain(import.meta.url)) process.exit(main(process.argv.slice(2)));
