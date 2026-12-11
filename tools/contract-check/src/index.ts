import { runContractCheck, suiteNames } from './check.js';

/**
 * `pnpm contract-check [-- <suite>...]` (S01-DR-029). S21 replaces it with the IF-46 tool by
 * 14 Dec; until then it prints the pending marker below and the API reports carry the schema
 * check. Provider suites registered in `src/suites.ts` already run here and fail the check.
 */
console.log('CONTRACT_CHECK_PENDING_IF46');
const { ok, lines } = await runContractCheck(suiteNames(process.argv.slice(2)));
for (const line of lines) console.log(line);
if (!ok) process.exitCode = 1;
