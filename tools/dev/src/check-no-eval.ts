import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isMain, rel } from './lib/fs.js';

/**
 * `pnpm no-eval` (S06-DR-034, T06-002): scans built JavaScript for code-evaluation tokens. Each
 * package with a `no-eval` script runs it over its `dist`, which holds the tsc output and the
 * browser bundle with every dependency inlined, so a dependency that ships `Function(` fails too.
 *
 * The scan is textual and deliberately strict: a token inside a comment or string also fails.
 * Assignments of the global `Function` to a variable (how Zod 4 hides its JIT probe) are printed
 * as notes; Zod runs jitless in these packages and `packages/pdl/test/security/jitless.test.ts`
 * proves at runtime that nothing constructs a function.
 */

export type NoEvalFinding = {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly token: string;
  readonly excerpt: string;
};

/** Banned tokens. The lookbehind skips identifiers that merely end in the token (`$ZodFunction`). */
export const NO_EVAL_TOKENS: readonly { readonly token: string; readonly pattern: RegExp }[] = [
  { token: 'eval(', pattern: /(?<![\w$])eval\s*\(/g },
  { token: 'Function(', pattern: /(?<![\w$])Function\s*\(/g },
  { token: 'new Function', pattern: /(?<![\w$])new\s+Function(?![\w$])/g },
  { token: 'import(', pattern: /(?<![\w$.])import\s*\(/g },
];

const FUNCTION_ALIAS = /=\s*Function(?![\w$])(?!\s*\()/g;
const SCANNED = /\.(?:js|mjs|cjs)$/;

function locate(text: string, index: number): { line: number; column: number } {
  let line = 1;
  let lineStart = 0;
  for (let i = text.indexOf('\n'); i !== -1 && i < index; i = text.indexOf('\n', i + 1)) {
    line++;
    lineStart = i + 1;
  }
  return { line, column: index - lineStart + 1 };
}

function excerpt(text: string, index: number): string {
  return text.slice(Math.max(0, index - 30), index + 40).replace(/\s+/g, ' ');
}

/** Returns every banned token in `text`; `file` only labels the findings. */
export function scanText(file: string, text: string): NoEvalFinding[] {
  const findings: NoEvalFinding[] = [];
  for (const { token, pattern } of NO_EVAL_TOKENS) {
    for (const match of text.matchAll(pattern)) {
      findings.push({
        file,
        token,
        ...locate(text, match.index),
        excerpt: excerpt(text, match.index),
      });
    }
  }
  return findings.sort((a, b) => a.line - b.line || a.column - b.column);
}

/** Counts `= Function` aliases (reported as notes, not failures). */
export function countFunctionAliases(text: string): number {
  return [...text.matchAll(FUNCTION_ALIAS)].length;
}

function listFiles(path: string): string[] {
  if (statSync(path).isFile()) return SCANNED.test(path) ? [path] : [];
  return readdirSync(path)
    .sort()
    .flatMap((name) => listFiles(join(path, name)));
}

export type NoEvalReport = {
  readonly files: readonly string[];
  readonly findings: readonly NoEvalFinding[];
  readonly aliases: readonly { readonly file: string; readonly count: number }[];
  readonly errors: readonly string[];
};

/** Scans files and directories (recursively, `.js`/`.mjs`/`.cjs` only). */
export function scanPaths(paths: readonly string[]): NoEvalReport {
  const errors: string[] = [];
  const files: string[] = [];
  if (paths.length === 0) errors.push('no paths given; pass built output such as dist');
  for (const path of paths) {
    if (!existsSync(path)) {
      errors.push(`${path}: not found (build first)`);
      continue;
    }
    const found = listFiles(path);
    if (found.length === 0) errors.push(`${path}: no JavaScript files to scan`);
    files.push(...found);
  }
  const findings: NoEvalFinding[] = [];
  const aliases: { file: string; count: number }[] = [];
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    findings.push(...scanText(file, text));
    const count = countFunctionAliases(text);
    if (count > 0) aliases.push({ file, count });
  }
  return { files, findings, aliases, errors };
}

function main(args: string[]): number {
  const report = scanPaths(args.map((arg) => resolve(arg)));
  for (const e of report.errors) console.log(`ERROR ${e}`);
  for (const f of report.findings) {
    console.log(
      `ERROR ${rel(f.file)}:${String(f.line)}:${String(f.column)} ${f.token}  …${f.excerpt}…`,
    );
  }
  for (const a of report.aliases) {
    console.log(
      `note  ${rel(a.file)}: ${String(a.count)} alias(es) of the global Function (not a call)`,
    );
  }
  console.log(
    `no-eval: ${String(report.files.length)} file(s) scanned, ${String(report.findings.length)} finding(s)`,
  );
  return report.errors.length + report.findings.length > 0 ? 1 : 0;
}

if (isMain(import.meta.url)) process.exit(main(process.argv.slice(2)));
