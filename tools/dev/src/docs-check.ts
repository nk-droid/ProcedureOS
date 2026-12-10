import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { isMain, read, rel, repoRoot, walk } from './lib/fs.js';

/**
 * `pnpm docs:check` (S01-DR-033): relative Markdown links must resolve; from 20 Dec 00:00 PT every
 * §23 deliverable must exist (before that, missing files are warnings).
 */
export const DELIVERABLES = [
  'README.md',
  'docs/ARCHITECTURE.md',
  'docs/GLOSSARY.md',
  'docs/DEVELOPMENT.md',
  'docs/ADR/README.md',
  'docs/SRS.md',
  'docs/PDL-SPEC.md',
  'docs/COMPILER.md',
  'docs/RUNTIME.md',
  'docs/SECURITY.md',
  'docs/INTEGRATIONS.md',
  'docs/OPERATIONS.md',
  'docs/TESTING.md',
  'docs/INSTALL-JUDGES.md',
  'docs/DEMO-SCRIPT.md',
  'docs/DECISION-TRACE.md',
  'docs/VALIDATION-PLAN.md',
  'docs/VALIDATION-RESULTS.md',
  'docs/DIFFERENTIATION.md',
  'docs/DEMO-FIXTURES.md',
  'docs/AUTHORITY-BOUNDARIES.md',
  'docs/QUALIFICATION-POLICY.md',
  'docs/CHANGE-RESPONSE.md',
] as const;

/** 2026-12-20T00:00:00-08:00 */
export const PRESENCE_ENFORCED_FROM = Date.parse('2026-12-20T08:00:00.000Z');

const LINK = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;

export function brokenLinks(file: string, markdown: string): string[] {
  const out: string[] = [];
  const withoutCode = markdown.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
  for (const match of withoutCode.matchAll(LINK)) {
    const target = match[1] ?? '';
    if (/^(https?:|mailto:|#)/.test(target)) continue;
    const path = decodeURIComponent(target.split('#')[0] ?? '');
    if (path === '') continue;
    if (!existsSync(resolve(dirname(file), path))) out.push(target);
  }
  return out;
}

export function checkDocs(root: string, now: number): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const files = [
    ...['README.md', 'CONTRIBUTING.md'].map((f) => join(root, f)).filter((f) => existsSync(f)),
    ...walk(join(root, 'docs'), /\.md$/),
  ];
  for (const file of files) {
    for (const target of brokenLinks(file, read(file)))
      errors.push(`${rel(file, root)}: broken link ${target}`);
  }
  for (const d of DELIVERABLES) {
    if (!existsSync(join(root, d))) {
      (now >= PRESENCE_ENFORCED_FROM ? errors : warnings).push(`missing §23 deliverable ${d}`);
    }
  }
  return { errors, warnings };
}

function main(): number {
  const { errors, warnings } = checkDocs(repoRoot, Date.now());
  for (const w of warnings) console.log(`WARNING ${w}`);
  for (const e of errors) console.log(`ERROR ${e}`);
  console.log(
    `docs:check: ${String(errors.length)} error(s), ${String(warnings.length)} warning(s)`,
  );
  return errors.length > 0 ? 1 : 0;
}

if (isMain(import.meta.url)) process.exit(main());
