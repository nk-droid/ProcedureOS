import { describe, expect, it } from 'vitest';
import {
  REFERENCE_BINDING,
  SRS_8_5_DECLARATION,
  declarationWith,
} from '../../test/fixtures/context/srs-8-5.js';
import { contractHashOf, contractRefOf, parseContextContract, resolvedMaxAge } from './contract.js';
import type { ContextContractV1 } from './contract.js';
import { normalizeContextDeclaration, validateContextDeclaration } from './declaration.js';
import { CHECKPOINT_KINDS, checkpointFromPdl } from './enums.js';
import type { ContextIssue } from './issues.js';

/** T05-004 / S05-AC-001 (schema part): the SRS §8.5 excerpt and its invalid variants. */

const codes = (issues: readonly ContextIssue[]) => issues.map((i) => i.code);

function normalized(): ContextContractV1 {
  const result = normalizeContextDeclaration(SRS_8_5_DECLARATION, REFERENCE_BINDING);
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.contract;
}

describe('the SRS §8.5 declaration', () => {
  it('validates against the IF-14 declaration schema', () => {
    expect(validateContextDeclaration(SRS_8_5_DECLARATION)).toEqual([]);
  });

  it('accepts fields the PDL marks nullable, as the fact schema does', () => {
    const facts = SRS_8_5_DECLARATION.contextFacts;
    const quality = facts.qualityContext;
    const declaration = {
      ...SRS_8_5_DECLARATION,
      contextFacts: {
        ...facts,
        qualityContext: {
          ...quality,
          fields: {
            ...quality.fields,
            sourceFindingIds: { type: 'array_of_string', nullable: true },
            scopeVersion: { type: 'string', nullable: true },
          },
        },
      },
    };
    expect(validateContextDeclaration(declaration)).toEqual([]);
    const result = normalizeContextDeclaration(declaration, REFERENCE_BINDING);
    expect(result.ok).toBe(true);
  });

  it('normalizes into a valid registered contract', () => {
    const contract = normalized();
    expect(contract).toMatchObject({
      schemaVersion: 1,
      key: 'manufacturing.scoped-supplier-qualification',
      version: '1.0.0',
      subjectScope: { kind: 'QUALIFICATION_SCOPE', identityMapping: 'STABLE_ID_OR_REVIEWED' },
      discovery: ['adapter:teamwork-graph-supported-relations@1.0.0'],
      authoritative: ['adapter:jira-scoped-quality@1.0.0'],
      facts: [
        {
          name: 'qualityContext',
          schemaRef: 'schema:scoped-quality-context@1.0.0',
          required: true,
        },
      ],
      freshness: { maxAgeSeconds: 120 },
      checkpoints: [
        'RUN_START',
        'CONTROLLED_APPROVAL',
        'QUALIFICATION_DECISION',
        'EXTERNAL_APPLICATION',
      ],
      onStale: 'context_review_and_hold',
      noResultsMeansClear: false,
      evaluationPrincipal: {
        interactive: 'INVOKING_USER',
        background: 'NONE',
        backgroundSources: [],
      },
    });
    expect(contract.sources.required.map((s) => s.key)).toEqual([
      'qualityFindingRegister',
      'correctiveActionRegister',
    ]);
    expect(parseContextContract(contract)).toEqual({ ok: true, contract });
    expect(contractRefOf(contract)).toBe(
      'context-contract:manufacturing.scoped-supplier-qualification@1.0.0',
    );
  });

  it('normalizes deterministically: equal input, equal hash', () => {
    expect(contractHashOf(normalized())).toBe(contractHashOf(normalized()));
    expect(contractHashOf(normalized())).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it('rejects noResultsMeansClear: true with NO_RESULTS_MEANS_CLEAR_FORBIDDEN', () => {
    const issues = validateContextDeclaration(declarationWith({ noResultsMeansClear: true }));
    expect(issues).toEqual([
      expect.objectContaining({
        path: 'contextContract.noResultsMeansClear',
        code: 'NO_RESULTS_MEANS_CLEAR_FORBIDDEN',
      }),
    ]);
  });

  it('rejects a DISCOVERY-only required source with REQUIRED_SOURCE_NOT_AUTHORITATIVE', () => {
    // No authoritative adapter: only the discovery adapter could serve the required sources.
    expect(
      codes(validateContextDeclaration(declarationWith({ authoritativeRecords: undefined }))),
    ).toEqual(['REQUIRED_SOURCE_NOT_AUTHORITATIVE']);
    // The discovery adapter named as authoritative too.
    expect(
      codes(
        validateContextDeclaration(
          declarationWith({
            authoritativeRecords: [
              'adapter:jira-scoped-quality@1.0.0',
              'adapter:teamwork-graph-supported-relations@1.0.0',
            ],
          }),
        ),
      ),
    ).toEqual(['REQUIRED_SOURCE_NOT_AUTHORITATIVE']);
    // A required source the profile binds to the discovery adapter.
    const result = normalizeContextDeclaration(
      declarationWith({ requiredSources: ['qualityFindingRegister', 'graphRelations'] }),
      REFERENCE_BINDING,
    );
    expect(result.ok ? [] : codes(result.issues)).toEqual(['REQUIRED_SOURCE_NOT_AUTHORITATIVE']);
  });

  it('rejects a required source no profile declares (S19 CF-SOURCE-UNSUPPORTED)', () => {
    const result = normalizeContextDeclaration(
      declarationWith({
        requiredSources: [
          'qualityFindingRegister',
          'correctiveActionRegister',
          'erpSupplierMaster',
        ],
      }),
      REFERENCE_BINDING,
    );
    expect(result.ok ? [] : result.issues).toEqual([
      expect.objectContaining({
        path: 'contextContract.requiredSources[2]',
        code: 'REQUIRED_SOURCE_NOT_AUTHORITATIVE',
      }),
    ]);
  });

  it('rejects a missing maxAgeSeconds with FRESHNESS_UNSPECIFIED', () => {
    expect(validateContextDeclaration(declarationWith({ maxAgeSeconds: undefined }))).toEqual([
      expect.objectContaining({
        path: 'contextContract.maxAgeSeconds',
        code: 'FRESHNESS_UNSPECIFIED',
      }),
    ]);
  });

  it('takes the freshness of each required fact when the contract has none', () => {
    const decl = declarationWith({ maxAgeSeconds: undefined });
    const facts = decl['contextFacts'] as typeof SRS_8_5_DECLARATION.contextFacts;
    const withFactAge = {
      ...decl,
      contextFacts: {
        qualityContext: {
          ...facts.qualityContext,
          sources: ['qualityFindingRegister', 'correctiveActionRegister'],
          maxAgeSeconds: 90,
        },
      },
    };
    const result = normalizeContextDeclaration(withFactAge, REFERENCE_BINDING);
    expect(result.ok && result.contract.freshness).toEqual({
      maxAgeSeconds: 90,
      perSource: { qualityFindingRegister: 90, correctiveActionRegister: 90 },
    });
  });

  it('rejects maxAgeSeconds outside 1–86,400', () => {
    for (const maxAgeSeconds of [0, 86_401, 1.5]) {
      expect(codes(validateContextDeclaration(declarationWith({ maxAgeSeconds })))).toEqual([null]);
    }
    for (const maxAgeSeconds of [1, 86_400]) {
      expect(validateContextDeclaration(declarationWith({ maxAgeSeconds }))).toEqual([]);
    }
  });

  it('rejects a source that is both prohibited and declared', () => {
    expect(
      codes(
        validateContextDeclaration(
          declarationWith({ prohibitedSources: ['qualityFindingRegister'] }),
        ),
      ),
    ).toEqual(['SOURCE_BOTH_PROHIBITED_AND_DECLARED']);
  });

  it('rejects a required fact that no context fact declares', () => {
    const issues = validateContextDeclaration(
      declarationWith({ requiredFacts: ['scopeResolved', 'qualityContext.notAField'] }),
    );
    expect(issues).toEqual([
      expect.objectContaining({ path: 'contextContract.requiredFacts[1]', code: null }),
    ]);
  });

  it('rejects unknown keys and a wrong negative-fact rule', () => {
    expect(validateContextDeclaration(declarationWith({ hiddenDefault: true })).length).toBe(1);
    expect(validateContextDeclaration(declarationWith({ negativeFactRule: 'none' })).length).toBe(
      1,
    );
  });
});

describe('PDL checkpoint names (S05-DR-036)', () => {
  it('map 1:1 onto CheckpointKind', () => {
    expect(
      ['run_start', 'controlled_approval', 'qualification_decision', 'external_application'].map(
        checkpointFromPdl,
      ),
    ).toEqual([...CHECKPOINT_KINDS]);
    expect(checkpointFromPdl('external_application_if_configured')).toBe('EXTERNAL_APPLICATION');
    expect(checkpointFromPdl('RUN_START')).toBeNull();
    expect(checkpointFromPdl('toString')).toBeNull();
  });

  it('reject an unknown checkpoint during normalization', () => {
    const result = normalizeContextDeclaration(SRS_8_5_DECLARATION, {
      ...REFERENCE_BINDING,
      checkpoints: ['run_start', 'midway'],
    });
    expect(result.ok ? [] : result.issues).toEqual([
      expect.objectContaining({ path: 'checkpoints[1]', code: null }),
    ]);
  });
});

describe('ContextContractV1 refinements', () => {
  const base = normalized();
  const issueCodes = (patch: Partial<Record<keyof ContextContractV1, unknown>>) => {
    const result = parseContextContract({ ...base, ...patch });
    return result.ok ? [] : codes(result.issues);
  };

  it('accepts the normalized reference contract', () => {
    expect(issueCodes({})).toEqual([]);
  });

  it('rejects noResultsMeansClear: true', () => {
    expect(issueCodes({ noResultsMeansClear: true })).toEqual(['NO_RESULTS_MEANS_CLEAR_FORBIDDEN']);
  });

  it('rejects a required source read through a discovery adapter', () => {
    const sources = {
      ...base.sources,
      required: [
        ...base.sources.required,
        { key: 'graphRelations', adapterRef: 'adapter:teamwork-graph-supported-relations@1.0.0' },
      ],
    };
    expect(issueCodes({ sources })).toEqual(['REQUIRED_SOURCE_NOT_AUTHORITATIVE']);
  });

  it('requires every required source to resolve a freshness limit', () => {
    expect(issueCodes({ freshness: {} })).toEqual([
      'FRESHNESS_UNSPECIFIED',
      'FRESHNESS_UNSPECIFIED',
    ]);
    const sources = {
      ...base.sources,
      required: base.sources.required.map((s) => ({ ...s, maxAgeSeconds: 60 })),
    };
    expect(issueCodes({ freshness: {}, sources })).toEqual([]);
    expect(
      resolvedMaxAge(
        { freshness: { maxAgeSeconds: 120, perSource: { a: 30 } } },
        {
          key: 'a',
          adapterRef: base.sources.required[0]!.adapterRef,
          maxAgeSeconds: 60,
        },
      ),
    ).toBe(30);
  });

  it('rejects a default on a required fact', () => {
    expect(
      issueCodes({
        optionalDefaults: {
          'qualityContext.nonWaivableBlocker': {
            value: false,
            rationale: 'Defaults never apply to required facts at all',
          },
        },
      }),
    ).toEqual(['DEFAULT_ON_REQUIRED_FACT']);
  });

  it('rejects a short default rationale and an undeclared fact', () => {
    expect(
      issueCodes({
        facts: [
          ...base.facts,
          { name: 'policyContext', schemaRef: 'schema:policy@1.0.0', required: false },
        ],
        optionalDefaults: { 'policyContext.pages': { value: [], rationale: 'too short' } },
      }),
    ).toEqual([null]);
    expect(
      issueCodes({
        optionalDefaults: {
          'otherFact.field': { value: 1, rationale: 'A rationale of twenty+ chars' },
        },
      }),
    ).toEqual([null]);
  });

  it('rejects background sources without a background principal', () => {
    expect(
      issueCodes({
        evaluationPrincipal: {
          interactive: 'INVOKING_USER',
          background: 'NONE',
          backgroundSources: ['qualityFindingRegister'],
        },
      }),
    ).toEqual([null]);
  });

  it('rejects an interactive principal other than the invoking user', () => {
    expect(
      issueCodes({
        evaluationPrincipal: {
          interactive: 'APP_SERVICE_PRINCIPAL',
          background: 'NONE',
          backgroundSources: [],
        },
      }),
    ).toEqual([null]);
  });
});
