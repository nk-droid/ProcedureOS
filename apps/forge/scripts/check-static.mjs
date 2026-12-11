// The Forge package has no compile step (the Forge CLI bundles functions). `build` asserts that
// the Custom UI resources built by @procedureos/web (one folder per entry, S17-DR-001) exist and
// contain no inline scripts, inline event handlers, inline <style> elements or style attributes,
// which the Custom UI CSP blocks (no 'unsafe-inline' for scripts or styles) [VERIFY: SPK-01 Q08].
// Only `workspace` is declared in manifest.yml today; S15 adds modules for the other entries.
import { existsSync, readFileSync } from 'node:fs';

const resources = ['workspace', 'issue-panel', 'macro', 'admin'].map(
  (entry) => `static/${entry}/index.html`,
);
const problems = [];
for (const p of resources) {
  const url = new URL(`../${p}`, import.meta.url);
  if (!existsSync(url)) {
    problems.push(`missing ${p} (run: pnpm --filter @procedureos/web build)`);
    continue;
  }
  const html = readFileSync(url, 'utf8');
  for (const tag of html.match(/<script\b[^>]*>/gi) ?? []) {
    if (!/\bsrc\s*=/i.test(tag))
      problems.push(`${p}: inline <script> is blocked by the Custom UI CSP`);
  }
  if (/\son[a-z]+\s*=/i.test(html)) problems.push(`${p}: inline event handler attribute`);
  if (/<style\b/i.test(html)) problems.push(`${p}: inline <style> is blocked by the Custom UI CSP`);
  if (/\sstyle\s*=/i.test(html)) problems.push(`${p}: style attribute is blocked by the CSP`);
}
if (problems.length > 0) {
  for (const m of problems) console.error(m);
  process.exit(1);
}
console.log(`Custom UI resources OK (${String(resources.length)} entries).`);
