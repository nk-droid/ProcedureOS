import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
export const FIXTURE_ROOT = 'fixtures/manufacturing';
export const REGISTRY_PATH = `${FIXTURE_ROOT}/identifiers.yaml`;
export const FIXTURE_SET_PATH = `${FIXTURE_ROOT}/fixture-set.yaml`;
export const PACKAGE_CONTENT_ROOT = 'packages/industry-manufacturing/package';
export const DEMO_DOC = 'docs/DEMO-FIXTURES.md';
