import type { AdapterResult, ContextVersionedRef } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { adapterDeclarationProblems, adapterResultProblems } from '../src/context-adapter.js';
import type { ContextAdapterDeclaration } from '../src/context-adapter.js';

/** T05-006: the adapter capability lint and completeness rules (S05-DR-060, -063). */

const declaration = (
  kind: 'DISCOVERY' | 'AUTHORITATIVE',
  supportsCompletenessAssertion: boolean,
): ContextAdapterDeclaration => ({
  ref: `adapter:${kind.toLowerCase()}@1.0.0` as ContextVersionedRef,
  kind,
  capabilities: {
    objectTypes: ['JIRA_ISSUE'],
    factFields: [],
    principals: ['INVOKING_USER'],
    callPaths: ['GATEWAY_USER'],
    supportsCompletenessAssertion,
    supportsDirectRead: true,
    maxRecords: 1000,
    live: true,
  },
});

const result = (patch: Partial<AdapterResult['completeness']> = {}): AdapterResult => ({
  outcome: 'OK',
  records: [],
  completeness: {
    assertedComplete: true,
    pagesFetched: 1,
    recordsReturned: 0,
    truncated: false,
    paginationConsistent: true,
    ...patch,
  },
  access: { permissionLimited: 'NO', issueSecurity: 'NONE_CONFIRMED' },
  unsupportedFields: [],
  missingScopes: [],
  checkedAt: '2026-12-16T09:00:00.000Z' as AdapterResult['checkedAt'],
  durationMs: 120,
  callPath: 'GATEWAY_USER',
});

describe('adapterDeclarationProblems', () => {
  it('refuses a DISCOVERY adapter that claims completeness', () => {
    expect(adapterDeclarationProblems(declaration('DISCOVERY', true))).toEqual([
      'a DISCOVERY adapter must declare supportsCompletenessAssertion = false',
    ]);
    expect(adapterDeclarationProblems(declaration('DISCOVERY', false))).toEqual([]);
    expect(adapterDeclarationProblems(declaration('AUTHORITATIVE', true))).toEqual([]);
  });
});

describe('adapterResultProblems', () => {
  it('accepts completeness from an authoritative adapter that declares it', () => {
    expect(adapterResultProblems(declaration('AUTHORITATIVE', true), result())).toEqual([]);
    expect(
      adapterResultProblems(declaration('DISCOVERY', false), result({ assertedComplete: false })),
    ).toEqual([]);
  });

  it('refuses completeness from discovery or undeclared adapters', () => {
    expect(adapterResultProblems(declaration('DISCOVERY', false), result())).toEqual([
      'a DISCOVERY adapter asserted completeness',
    ]);
    expect(adapterResultProblems(declaration('AUTHORITATIVE', false), result())).toEqual([
      'the adapter does not declare supportsCompletenessAssertion',
    ]);
  });

  it('refuses completeness over inconsistent pages, limited access or a partial outcome', () => {
    const authoritative = declaration('AUTHORITATIVE', true);
    expect(
      adapterResultProblems(authoritative, result({ paginationConsistent: false })),
    ).toHaveLength(1);
    expect(
      adapterResultProblems(authoritative, {
        ...result(),
        outcome: 'PARTIAL',
        access: { permissionLimited: 'UNDETERMINABLE', issueSecurity: 'UNVERIFIED' },
      }),
    ).toEqual([
      'completeness asserted while access may be limited',
      'completeness asserted with outcome PARTIAL',
    ]);
  });
});
