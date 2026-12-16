import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { FactFieldValue, Instant, Sha256, SourceCoverage } from '@procedureos/contracts';
import { evaluate } from '@procedureos/pdl';
import { adaptIr } from '../../src/ir/adapter.js';
import type { DecisionSnapshot } from '../../src/decision/inputs.js';
import type { RuntimeEvaluator } from '../../src/types/env.js';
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

/**
 * The S19 reference procedure v1.0.0 (`manufacturing.scoped-supplier-qualification`, IF-43) as
 * the S06 compiler emits it: `fixtures/scoped-supplier-qualification-1.0.0.ir.json`, kept in step
 * with the package by the control-plane T10-008 contract test.
 */
export function supplierQualificationIr(): RuntimeIr {
  const path = fileURLToPath(
    new URL('../fixtures/scoped-supplier-qualification-1.0.0.ir.json', import.meta.url),
  );
  const adapted = adaptIr(JSON.parse(readFileSync(path, 'utf8')) as unknown, ARTIFACT_HASH);
  if (!adapted.ok) throw new Error(`supplier IR does not adapt: ${JSON.stringify(adapted)}`);
  return adapted.ir;
}

/** The S06 reference evaluator (IF-20). */
export const evaluator: RuntimeEvaluator = { evaluate };

export type FieldOptions = Partial<
  Pick<FactFieldValue, 'valueState' | 'provenanceClass' | 'verificationStatus'>
> & { readonly sourceKey?: string; readonly objectKey?: string };

/** A fact field read from Jira directly (S05 `FactFieldValue`). */
export function field(value: FactFieldValue['value'], options: FieldOptions = {}): FactFieldValue {
  return {
    value,
    valueState: options.valueState ?? (value === null ? 'NULL_UNKNOWN' : 'VALUE'),
    reasons: [],
    provenanceClass: options.provenanceClass ?? 'AUTHORITATIVE_SOURCE',
    queryMethods: ['DIRECT_SOURCE_API'],
    discoveryMethods: [],
    verificationStatus: options.verificationStatus ?? 'VERIFIED_BY_AUTHORITATIVE_SOURCE',
    graphAttributed: false,
    sourceRefs: [
      {
        system: 'JIRA',
        objectKey: options.objectKey ?? 'NCR-204',
        version: null,
        retrievedAt: AT,
        accessContext: 'INVOKING_USER',
        queryMethod: 'DIRECT_SOURCE_API',
        mappingIds: [],
        sourceKey: options.sourceKey ?? 'qualityFindingRegister',
      },
    ],
    inclusion: [],
  } as FactFieldValue;
}

export type QualityFacts = {
  readonly scopeResolved?: FactFieldValue;
  readonly applicableUnresolvedFinding?: FactFieldValue;
  readonly nonWaivableBlocker?: FactFieldValue;
  readonly requiredEffectivenessUnverified?: FactFieldValue;
  readonly state?: FactFieldValue;
};

/** An S05 snapshot of `qualityContext`; defaults: scope resolved, no finding, no blocker. */
export function snapshot(
  facts: QualityFacts = {},
  coverage: SourceCoverage['coverage'] = 'COMPLETE_WITHIN_DECLARED_SCOPE',
): DecisionSnapshot {
  return {
    id: 'css_01JF0000000000000000000001',
    hash: `sha256:${'c'.repeat(64)}` as Sha256,
    evaluation: {
      accessContext: 'INVOKING_USER',
      principalKind: 'USER',
      principalRef: 'account-0001',
      evaluationTime: AT,
      checkedAt: AT,
      freshUntil: null,
    },
    facts: {
      qualityContext: {
        schemaRef: 'schema:scoped-quality-context@1.0.0',
        required: true,
        state: 'known',
        fields: {
          state: facts.state ?? field('known', { valueState: 'SYSTEM' }),
          scopeResolved: facts.scopeResolved ?? field(true),
          applicableUnresolvedFinding: facts.applicableUnresolvedFinding ?? field(false),
          nonWaivableBlocker: facts.nonWaivableBlocker ?? field(false),
          requiredEffectivenessUnverified:
            facts.requiredEffectivenessUnverified ??
            field(false, { sourceKey: 'correctiveActionRegister', objectKey: 'CAPA-88' }),
        },
      },
    },
    sources: [
      ...['qualityFindingRegister', 'correctiveActionRegister'].map(
        (sourceKey) =>
          ({ sourceKey, role: 'REQUIRED', coverage, truncated: false }) as SourceCoverage,
      ),
    ],
  } as unknown as DecisionSnapshot;
}
