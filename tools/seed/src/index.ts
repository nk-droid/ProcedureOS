import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { compileFailureDraft } from './compile-failures.js';
import { buildJiraCsv } from './jira/csv.js';
import { CSV_PATH, loadJiraContent } from './jira/model.js';
import { repoRoot } from './paths.js';
import { PROFILES, buildPlan, type ProfileName } from './procedureos/plan.js';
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
  if (command === 'cf-draft') {
    // Prints the full draft of one compile-failure fixture (reference procedure v1.0.0 plus its edit).
    process.stdout.write(compileFailureDraft(repoRoot, argv[1] ?? ''));
    return 0;
  }
  if (command === 'procedureos-plan') {
    // Dry run only: prints the setup commands for the demo tenant as JSON. It calls nothing.
    const flag = (name: string): string | undefined => {
      const at = argv.indexOf(`--${name}`);
      return at < 0 ? undefined : argv[at + 1];
    };
    const profile = (flag('profile') ?? 'COMPACT_3') as ProfileName;
    if (!PROFILES.includes(profile))
      throw new Error(`--profile must be one of ${PROFILES.join(', ')}`);
    const accountsFile = flag('accounts');
    const accounts =
      accountsFile === undefined
        ? {}
        : (JSON.parse(readFileSync(accountsFile, 'utf8')) as Record<string, string>);
    const plan = buildPlan(loadContentFiles(repoRoot), { profile, accounts });
    console.log(JSON.stringify(plan, null, 2));
    if (plan.unbound.length > 0) {
      console.error(`no account for: ${plan.unbound.join(', ')} (pass --accounts <file.json>)`);
    }
    return 0;
  }
  console.error(
    'usage: pnpm seed validate | jira-csv | cf-draft <KEY> | procedureos-plan [--profile P] [--accounts F]',
  );
  return 2;
}

process.exitCode = main(process.argv.slice(2));
