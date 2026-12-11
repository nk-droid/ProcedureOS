import { SUITES } from './suites.js';
import type { ContractSuite, SuiteCaseResult } from './suites.js';

/**
 * Suite names from the command line: positional names or `--suite <name>`. A bare `--`, as
 * `pnpm contract-check -- <name>` may pass it through, is ignored. No names selects every suite.
 */
export function suiteNames(argv: readonly string[]): string[] {
  const names: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined || arg === '--') continue;
    if (arg === '--suite') {
      names.push(argv[i + 1] ?? '');
      i += 1;
    } else if (arg.startsWith('--suite=')) {
      names.push(arg.slice('--suite='.length));
    } else {
      names.push(arg);
    }
  }
  return names;
}

export type CheckOutcome = { readonly ok: boolean; readonly lines: readonly string[] };

/** Runs the named suites (all when none are named); fails on an unknown name or a failed case. */
export async function runContractCheck(
  names: readonly string[],
  suites: readonly ContractSuite[] = SUITES,
): Promise<CheckOutcome> {
  const unknown = names.filter((name) => !suites.some((suite) => suite.name === name));
  if (unknown.length > 0) {
    const registered = suites.map((suite) => suite.name).join(', ');
    return {
      ok: false,
      lines: [`Unknown suite: ${unknown.join(', ')}. Registered suites: ${registered}.`],
    };
  }
  const selected =
    names.length === 0 ? suites : suites.filter((suite) => names.includes(suite.name));
  const lines: string[] = [];
  let ok = true;
  for (const suite of selected) {
    const label = `${suite.ifId} ${suite.name} (${suite.owner}, ${suite.target})`;
    let results: readonly SuiteCaseResult[];
    try {
      results = await suite.run();
    } catch (error) {
      ok = false;
      lines.push(`${label}: did not run: ${String(error)}`);
      continue;
    }
    const count = (status: SuiteCaseResult['status']): number =>
      results.filter((result) => result.status === status).length;
    lines.push(
      `${label}: ${String(count('PASSED'))} passed, ${String(count('FAILED'))} failed, ` +
        `${String(count('SKIPPED'))} skipped`,
    );
    if (results.length === 0) {
      ok = false;
      lines.push('  no cases ran');
    }
    for (const result of results) {
      if (result.status !== 'FAILED') continue;
      ok = false;
      lines.push(`  FAILED ${result.id}: ${result.reason ?? 'no reason given'}`);
    }
  }
  return { ok, lines };
}
