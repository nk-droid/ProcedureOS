import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { isMain, repoRoot } from './lib/fs.js';

/**
 * Forge guards run by `ci / forge-lint`:
 * - `env`: `apps/forge/forge-env.schema.json` may declare only non-secret variables (S01-DR-036):
 *   no name matching /(SECRET|TOKEN|KEY|PASSWORD)/i and `additionalProperties: false`.
 * - `scopes --base <file>`: a manifest change that adds a permission (scope or external egress)
 *   fails unless the PR carries label `scope-change` and touches a scope-explanation document
 *   (S01-DR-031). S15 has not fixed that document's path, so any `docs/**\/*scope*.md` counts.
 */
const SECRET_NAME = /(SECRET|TOKEN|KEY|PASSWORD)/i;
export const SCOPE_DOC = /^docs\/.*scope[^/]*\.md$/i;

export function checkEnvSchema(schema: unknown): string[] {
  const s = schema as { additionalProperties?: unknown; properties?: Record<string, unknown> };
  const errors: string[] = [];
  if (s.additionalProperties !== false)
    errors.push('forge-env schema must set additionalProperties: false');
  for (const name of Object.keys(s.properties ?? {})) {
    if (SECRET_NAME.test(name))
      errors.push(
        `forge env variable ${name} looks secret; Forge variables hold public configuration only`,
      );
  }
  return errors;
}

/** Flattened permission entries (`scope:<name>`, `external.<kind>.<side>:<json>`). */
export function permissionEntries(manifestYaml: string): Set<string> {
  const doc = (parse(manifestYaml) ?? {}) as {
    permissions?: { scopes?: unknown[]; external?: Record<string, unknown> };
  };
  const out = new Set<string>();
  for (const scope of doc.permissions?.scopes ?? []) out.add(`scope:${JSON.stringify(scope)}`);
  const walk = (prefix: string, value: unknown): void => {
    if (Array.isArray(value)) for (const v of value) out.add(`${prefix}:${JSON.stringify(v)}`);
    else if (value !== null && typeof value === 'object')
      for (const [k, v] of Object.entries(value)) walk(`${prefix}.${k}`, v);
    else if (value !== undefined) out.add(`${prefix}:${JSON.stringify(value)}`);
  };
  walk('external', doc.permissions?.external);
  return out;
}

export function addedPermissions(baseYaml: string, headYaml: string): string[] {
  const base = permissionEntries(baseYaml);
  return [...permissionEntries(headYaml)].filter((e) => !base.has(e));
}

export function scopeChangeAllowed(
  added: string[],
  labels: string[],
  changedFiles: string[],
): string[] {
  if (added.length === 0) return [];
  const errors: string[] = [];
  if (!labels.includes('scope-change'))
    errors.push(`manifest adds ${added.join(', ')} but the PR lacks label scope-change`);
  if (!changedFiles.some((f) => SCOPE_DOC.test(f)))
    errors.push(
      'manifest adds permissions but no scope-explanation document (docs/**/*scope*.md) changed',
    );
  return errors;
}

function main(argv: string[]): number {
  const [cmd] = argv;
  let errors: string[];
  if (cmd === 'env') {
    errors = checkEnvSchema(
      JSON.parse(readFileSync(join(repoRoot, 'apps/forge/forge-env.schema.json'), 'utf8')),
    );
  } else if (cmd === 'scopes') {
    const baseFile = argv[argv.indexOf('--base') + 1];
    if (!argv.includes('--base') || baseFile === undefined) {
      console.log(
        'usage: forge-guards scopes --base <manifest> [--labels a,b] [--changed-files <file>]',
      );
      return 2;
    }
    const labels = (argv[argv.indexOf('--labels') + 1] ?? '').split(',').filter(Boolean);
    const changedFile = argv.includes('--changed-files')
      ? argv[argv.indexOf('--changed-files') + 1]
      : undefined;
    const changed =
      changedFile === undefined
        ? []
        : readFileSync(changedFile, 'utf8').split('\n').filter(Boolean);
    const added = addedPermissions(
      readFileSync(baseFile, 'utf8'),
      readFileSync(join(repoRoot, 'apps/forge/manifest.yml'), 'utf8'),
    );
    errors = scopeChangeAllowed(added, argv.includes('--labels') ? labels : [], changed);
    console.log(`forge-guards scopes: ${String(added.length)} added permission(s)`);
  } else {
    console.log('usage: forge-guards env | scopes --base <manifest>');
    return 2;
  }
  for (const e of errors) console.log(`ERROR ${e}`);
  console.log(`forge-guards ${cmd}: ${String(errors.length)} error(s)`);
  return errors.length > 0 ? 1 : 0;
}

if (isMain(import.meta.url)) process.exit(main(process.argv.slice(2)));
