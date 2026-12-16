import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { buildJiraCsv } from './jira/csv.js';
import { CSV_PATH, loadJiraContent } from './jira/model.js';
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
  if (command === 'jira-csv') {
    const content = loadJiraContent(loadContentFiles(repoRoot));
    if (content === null) throw new Error('Jira content missing');
    const target = join(repoRoot, CSV_PATH);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, buildJiraCsv(content));
    console.log(`wrote ${CSV_PATH} (${String(content.records.length)} records)`);
    return 0;
  }
  console.error('usage: pnpm seed validate | pnpm seed jira-csv');
  return 2;
}

process.exitCode = main(process.argv.slice(2));
