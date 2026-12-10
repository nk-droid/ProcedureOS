import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMain, read, repoRoot } from './lib/fs.js';

/**
 * Generators (S01 design §2.5): `gen:adr <title>`, `gen:spike <nn> <slug>`,
 * `gen:module <name>`, `gen:migration <module> <desc>`. Idempotent: refuse to overwrite.
 */
export const MODULES = [
  'tenancy',
  'iam',
  'source',
  'context',
  'compiler',
  'extraction',
  'designer',
  'procedure',
  'testing',
  'runtime',
  'work',
  'evidence',
  'audit',
  'deviation',
  'change',
  'integration',
  'agent-gateway',
  'analytics',
  'validation',
  'ops',
] as const;

export const slugify = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);

export function nextAdrNumber(files: string[]): number {
  const nums = files
    .map((f) => /^ADR-(\d{3})-/.exec(f)?.[1])
    .filter((n): n is string => n !== undefined)
    .map(Number);
  return (nums.length === 0 ? 0 : Math.max(...nums)) + 1;
}

/** Next migration number; refuses gaps or duplicates in the existing sequence. */
export function nextMigrationNumber(files: string[]): number {
  const nums = files
    .map((f) => /^(\d{4})_/.exec(f)?.[1])
    .filter((n): n is string => n !== undefined)
    .map(Number)
    .sort((a, b) => a - b);
  nums.forEach((n, i) => {
    if (n !== i + 1)
      throw new Error(`migration sequence has a gap or duplicate at ${String(n).padStart(4, '0')}`);
  });
  return nums.length + 1;
}

function writeNew(path: string, content: string): void {
  if (existsSync(path)) throw new Error(`refusing to overwrite ${path}`);
  writeFileSync(path, content);
  console.log(`created ${path.replace(`${repoRoot}/`, '')}`);
}

function main([kind, ...args]: string[]): number {
  const today = new Date().toISOString().slice(0, 10);
  try {
    switch (kind) {
      case 'adr': {
        const title = args.join(' ').trim();
        if (title === '') throw new Error('usage: gen:adr <title>');
        const dir = join(repoRoot, 'docs/ADR');
        const id = `ADR-${String(nextAdrNumber(readdirSync(dir))).padStart(3, '0')}`;
        const body = read(join(dir, '_template.md'))
          .replace(/^id: .*$/m, `id: ${id}`)
          .replace(/^title: .*$/m, `title: ${title}`)
          .replace(/^status: .*$/m, 'status: Proposed')
          .replace(/^date: .*$/m, `date: ${today}`)
          .replace(/^# ADR-\d{3}.*$/m, `# ${id} — ${title}`);
        writeNew(join(dir, `${id}-${slugify(title)}.md`), body);
        console.log('Add the ADR to docs/ADR/README.md (index) — `pnpm adr:lint` checks it.');
        return 0;
      }
      case 'spike': {
        const [nn, slug] = args;
        if (nn === undefined || !/^\d{2}$/.test(nn) || slug === undefined)
          throw new Error('usage: gen:spike <nn> <slug>');
        const dir = join(repoRoot, 'docs/ADR/spikes');
        const body = read(join(dir, '_template.md'))
          .replace(/^id: .*$/m, `id: SPK-${nn}`)
          .replace(/^start: .*$/m, `start: ${today}`);
        writeNew(join(dir, `SPK-${nn}-${slugify(slug)}.md`), body);
        return 0;
      }
      case 'module': {
        const [name] = args;
        if (name === undefined || !(MODULES as readonly string[]).includes(name)) {
          throw new Error(
            `unknown module "${name ?? ''}"; allowed (S00 §6): ${MODULES.join(', ')}`,
          );
        }
        const dir = join(repoRoot, 'apps/control-plane/src/modules', name);
        mkdirSync(dir, { recursive: true });
        writeNew(
          join(dir, 'index.ts'),
          `/** Module \`${name}\` public service interface (S00 §6). */\nexport {};\n`,
        );
        return 0;
      }
      case 'migration': {
        const [module, ...desc] = args;
        const allowed = ['kernel', ...MODULES.map((m) => m.replace(/-/g, '_'))];
        if (module === undefined || !allowed.includes(module) || desc.length === 0) {
          throw new Error(`usage: gen:migration <${allowed.join('|')}> <description>`);
        }
        const dir = join(repoRoot, 'apps/control-plane/migrations');
        mkdirSync(dir, { recursive: true });
        const n = String(
          nextMigrationNumber(readdirSync(dir).filter((f) => f.endsWith('.sql'))),
        ).padStart(4, '0');
        const name = `${n}_${module}_${slugify(desc.join(' ')).replace(/-/g, '_')}.sql`;
        writeNew(
          join(dir, name),
          `-- ${name}\n-- Idempotent DDL only (S01-DR-061). Backfills are jobs, not migrations.\n`,
        );
        return 0;
      }
      case undefined:
      default:
        throw new Error('usage: gen.ts adr|spike|module|migration ...');
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

if (isMain(import.meta.url)) process.exit(main(process.argv.slice(2)));
