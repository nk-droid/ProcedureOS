import { compile, COMPILER_VERSION } from '@procedureos/compiler';
import { procedureText, PUBLICATION_OPTIONS, referenceEnvironment } from './compile-env.js';

/**
 * Compiles the reference procedure once and writes the result as JSON to stdout. The T19-008
 * test runs this in separate Node processes to show that the hashes do not depend on process
 * state (IF-43).
 */
const started = performance.now();
const out = compile({ text: procedureText() }, referenceEnvironment(), PUBLICATION_OPTIONS);
const ms = performance.now() - started;
process.stdout.write(
  JSON.stringify({
    compilerVersion: COMPILER_VERSION,
    status: out.status,
    diagnostics: out.diagnostics.map((d) => `${d.severity} ${d.code}`),
    hashes: out.hashes,
    optionsHash: out.optionsHash,
    ms,
  }),
);
