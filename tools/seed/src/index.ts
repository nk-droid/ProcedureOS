import { repoRoot } from './paths.js';
import { formatIssue, validateContent } from './validate/index.js';
import { loadContentFiles } from './validate/load.js';

/** `pnpm seed <command>` — S19 Northstar fixture tooling. */
function main(argv: readonly string[]): number {
  const [command] = argv;
  if (command === 'validate') {
    const files = loadContentFiles(repoRoot);
    const issues = validateContent(files);
    for (const i of issues) console.error(formatIssue(i));
    console.log(`seed validate: ${String(files.size)} files, ${String(issues.length)} issue(s)`);
    return issues.length === 0 ? 0 : 1;
  }
  console.error('usage: pnpm seed validate');
  return 2;
}

process.exitCode = main(process.argv.slice(2));
