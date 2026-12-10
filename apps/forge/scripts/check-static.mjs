// The Forge package has no compile step (the Forge CLI bundles functions). `build` asserts that
// the Custom UI resources declared in manifest.yml exist (built by @procedureos/web) and contain no
// inline scripts or inline event handlers, which the Custom UI CSP blocks [VERIFY: SPK-01 Q08].
import { existsSync, readFileSync } from 'node:fs';

const resources = ['static/workspace/index.html'];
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
}
if (problems.length > 0) {
  for (const m of problems) console.error(m);
  process.exit(1);
}
console.log(`Custom UI resources OK (${String(resources.length)} entry).`);
