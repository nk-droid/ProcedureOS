import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Instant, Sha256 } from '@procedureos/contracts';
import { adaptIr } from '../../src/ir/adapter.js';
import type { RuntimeIr } from '../../src/types/ir-view.js';

/**
 * The reference procedure compiled by S06 (IF-21): `fixtures/reference-ir.json`, compiled from
 * `fixtures/reference-procedure.json` and kept current by the control-plane contract test.
 * Supplier qualification modelled on SRS §8.5: rules route to STANDARD, ENHANCED (containment
 * evidence and a quality approval), HOLD or CONTEXT_REVIEW.
 */
export const ARTIFACT_HASH = `sha256:${'a'.repeat(64)}` as Sha256;
export const AT = '2026-12-10T12:00:00.000Z' as Instant;

export function rawReferenceIr(): Record<string, unknown> {
  const path = fileURLToPath(new URL('../fixtures/reference-ir.json', import.meta.url));
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
}

export function referenceIr(): RuntimeIr {
  const adapted = adaptIr(rawReferenceIr(), ARTIFACT_HASH);
  if (!adapted.ok) throw new Error(`reference IR does not adapt: ${JSON.stringify(adapted)}`);
  return adapted.ir;
}
