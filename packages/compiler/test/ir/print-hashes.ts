/** Prints the reference procedure's hashes; run in separate processes by the determinism test. */
import { compileDoc, qualification } from '../support.js';

process.stdout.write(JSON.stringify(compileDoc(qualification()).hashes));
