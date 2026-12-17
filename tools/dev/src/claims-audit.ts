import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { isMain, read, rel, repoRoot, walk } from './lib/fs.js';

/**
 * `pnpm release:claims-audit` (S23 T23-026, PRG-041). Extracts every claim and its evidence comment
 * from the Devpost text, checks that each named file exists and each named test title is present in
 * the cited test files, and writes `docs/release/r1/claims-audit.csv`. Exits non-zero on UNPROVEN.
 * A PROVEN status means the evidence resolves; the cited tests are run separately.
 */
export type Status = 'PROVEN' | 'LIVE-ONLY' | 'UNPROVEN';
export type Kind = 'test' | 'demo beat' | 'live';

export type AuditRow = {
  id: string;
  claim: string;
  evidence: string;
  kind: Kind;
  status: Status;
  problems: string[];
};

const START = '<!-- DEVPOST TEXT STARTS -->';
const END = '<!-- DEVPOST TEXT ENDS -->';
const COMMENT = /<!--\s*claim(?::\s*([^>]*?))?\s*->\s*([\s\S]*?)-->/g;
const FILE = /[A-Za-z0-9_@./-]+\.(?:test\.tsx?|tsx?|yml|md)\b/g;
const TITLE = /"([^"]+)"/g;
const BEAT = /\bbeats?\s+(\d)(?:\s*-\s*(\d))?/gi;
const VERIFY = /\[VERIFY:\s*([^\]]*)\]/g;
const LIVE_VERIFY = /^(live|SPK-|Gate|official rules)/i;
const FORBIDDEN =
  /(?<!-)\b(first|only|unique|guarantee[sd]?|compliant|certified|customers|real-time|instantly|Teamwork Graph|Rovo|MCP)\b/gi;

export function extractClaims(markdown: string): { id: string; claim: string; evidence: string }[] {
  const start = markdown.indexOf(START);
  const end = markdown.indexOf(END);
  const body = start >= 0 && end > start ? markdown.slice(start + START.length, end) : markdown;
  const out: { id: string; claim: string; evidence: string }[] = [];
  let n = 0;
  for (const m of body.matchAll(COMMENT)) {
    n += 1;
    const before = body.slice(0, m.index).split('\n');
    const lines: string[] = [];
    for (let i = before.length - 1; i >= 0; i--) {
      const line = before[i] ?? '';
      if (line.trim() === '' && lines.length > 0) break;
      if (/^\s*<!--.*-->\s*$/.test(line) || line.trim() === '') continue;
      lines.unshift(line.trim());
      if (line.trim().startsWith('- ')) break;
    }
    const label = (m[1] ?? '').trim();
    const id = `CL-${String(n).padStart(2, '0')}${label ? `:${label}` : ''}`;
    out.push({
      id,
      claim: lines.join(' ').replace(/^- /, '').replace(/\s+/g, ' ').trim(),
      evidence: (m[2] ?? '').replace(/\s+/g, ' ').trim(),
    });
  }
  return out;
}

export function auditClaims(
  root: string,
  claims: { id: string; claim: string; evidence: string }[],
  devpostText: string,
): AuditRow[] {
  const files = ['apps', 'packages', 'tools', 'docs'].flatMap((d) =>
    walk(join(root, d), /\.(tsx?|yml|md)$/),
  );
  const resolveFile = (token: string): string | undefined => {
    if (token.includes('/')) return existsSync(join(root, token)) ? join(root, token) : undefined;
    return files.find((f) => basename(f) === token);
  };
  const demoScript = read(join(root, 'docs/DEMO-SCRIPT.md'));
  const rows: AuditRow[] = [];
  for (const c of claims) {
    const problems: string[] = [];
    const found: string[] = [];
    for (const token of new Set(c.evidence.match(FILE) ?? [])) {
      const path = resolveFile(token);
      if (path === undefined) problems.push(`missing file ${token}`);
      else found.push(path);
    }
    const testFiles = found.filter((f) => /\.test\.tsx?$/.test(f));
    for (const t of c.evidence.matchAll(TITLE)) {
      const segments = (t[1] ?? '')
        .split(/\.\.\.|…/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      const sources = testFiles.map((f) => read(f));
      for (const seg of segments) {
        if (!sources.some((s) => s.includes(seg))) problems.push(`title not found: "${seg}"`);
      }
    }
    let beats = 0;
    for (const b of c.evidence.matchAll(BEAT)) {
      for (const n of [b[1], b[2]]) {
        if (n === undefined) continue;
        beats += 1;
        if (!new RegExp(`^## Beat ${n}\\b`, 'm').test(demoScript))
          problems.push(`no beat ${n} in DEMO-SCRIPT.md`);
      }
    }
    let live = false;
    for (const v of c.evidence.matchAll(VERIFY)) {
      if (LIVE_VERIFY.test((v[1] ?? '').trim())) live = true;
      else problems.push(`open marker [VERIFY: ${(v[1] ?? '').trim()}]`);
    }
    if (found.length === 0 && beats === 0) problems.push('no evidence named');
    const kind: Kind = live ? 'live' : testFiles.length > 0 ? 'test' : 'demo beat';
    const status: Status = problems.length > 0 ? 'UNPROVEN' : live ? 'LIVE-ONLY' : 'PROVEN';
    rows.push({ id: c.id, claim: c.claim, evidence: c.evidence, kind, status, problems });
  }
  const forbidden = new Set<string>();
  const trimmed = devpostText.replace(/## Limitations and roadmap[\s\S]*?(?=\n## )/, '');
  for (const line of trimmed.replace(/<!--[\s\S]*?-->/g, '').split('\n')) {
    for (const m of line.matchAll(FORBIDDEN)) forbidden.add(`${m[0]}: ${line.trim().slice(0, 80)}`);
  }
  for (const f of forbidden) {
    rows.push({
      id: `FP-${String(rows.length + 1).padStart(2, '0')}`,
      claim: f,
      evidence: 'forbidden phrase scan',
      kind: 'test',
      status: 'UNPROVEN',
      problems: ['forbidden phrase'],
    });
  }
  return rows;
}

const csvCell = (v: string): string => `"${v.replace(/"/g, '""')}"`;

export function toCsv(rows: AuditRow[]): string {
  const head = ['claim_id', 'claim', 'evidence', 'kind', 'status', 'problems'];
  const lines = rows.map((r) =>
    [r.id, r.claim, r.evidence, r.kind, r.status, r.problems.join('; ')].map(csvCell).join(','),
  );
  return `${head.join(',')}\n${lines.join('\n')}\n`;
}

function main(): number {
  const path = join(repoRoot, 'docs/release/r1/submission/DEVPOST.md');
  const markdown = read(path);
  const start = markdown.indexOf(START);
  const end = markdown.indexOf(END);
  const rows = auditClaims(repoRoot, extractClaims(markdown), markdown.slice(start, end));
  const out = join(repoRoot, 'docs/release/r1/claims-audit.csv');
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, toCsv(rows));
  const count = (s: Status): number => rows.filter((r) => r.status === s).length;
  for (const r of rows.filter((x) => x.status === 'UNPROVEN'))
    console.log(`UNPROVEN ${r.id}: ${r.problems.join('; ')}`);
  console.log(
    `claims-audit: ${String(rows.length)} claims, PROVEN ${String(count('PROVEN'))}, LIVE-ONLY ${String(count('LIVE-ONLY'))}, UNPROVEN ${String(count('UNPROVEN'))} -> ${rel(out)}`,
  );
  return count('UNPROVEN') > 0 ? 1 : 0;
}

if (isMain(import.meta.url)) process.exit(main());
