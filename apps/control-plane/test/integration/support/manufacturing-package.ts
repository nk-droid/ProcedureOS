import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoRoot } from '@procedureos/kernel/testing';
import { parsePdl } from '@procedureos/pdl';

/*
 * The S19 reference procedure (packages/industry-manufacturing/package) as the designer saves it.
 * The package it imports is served by the production compile catalog
 * (`manufacturingCompileCatalog`, composition/industry.ts).
 */

const PACKAGE_ROOT = join(repoRoot(), 'packages/industry-manufacturing/package');

const PROCEDURES = join(PACKAGE_ROOT, 'procedures/scoped-supplier-qualification');

/** The reference procedure's PDL as JSON (what the designer saves). */
export function procedureDocument(version: '1.0.0' | '1.1.0' = '1.0.0'): unknown {
  const parsed = parsePdl(readFileSync(join(PROCEDURES, `${version}.pdl.yaml`), 'utf8'));
  if (!parsed.ok) throw new Error(`the reference procedure ${version} does not parse`);
  return JSON.parse(JSON.stringify(parsed.value)) as unknown;
}
