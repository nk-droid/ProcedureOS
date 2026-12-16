import { describe, expect, it } from 'vitest';
import { contextRef, parseCanonicalKey, parseContextRef, zCanonicalKey } from './ids.js';
import { isEstablishingMethod, normalizeExternalValue } from './mapping.js';

/** T05-004: the S05-DR-002 canonical-key grammar, S05-DR-049 refs and S05-DR-052 values. */

describe('canonical keys (S05-DR-002)', () => {
  it.each([
    'jira:issue:10231',
    'jira:project:10000',
    'confluence:page:98304',
    'confluence:space:65538',
    'atlassian:user:557058:0f3e7c4a-role-quality',
    'atlassian:team:team-9f2c',
    'graph:ari:cloud:jira:site-1:issue/10231',
    'pos:qsc_01JF3Z8Q4M7N2P5R6S9T0V1W2X',
    'canonical:SUPPLIER_SITE:SUP-ACME-SITE-01',
    'canonical:COMPONENT_REVISION:BRK-17/C',
  ])('accepts %s', (key) => {
    expect(parseCanonicalKey(key).ok).toBe(true);
    expect(zCanonicalKey.safeParse(key).success).toBe(true);
  });

  it.each([
    // Jira issue keys and display names are never identity.
    'jira:issue:QA-42',
    'jira:issue:',
    'confluence:page:Supplier SOP',
    'canonical:VENDOR:SUP-1',
    'canonical:SUPPLIER:',
    'pos:qsc_lowercase',
    'graph:10231',
    'none',
    `canonical:SUBJECT:${'x'.repeat(129)}`,
  ])('rejects %s', (key) => {
    expect(parseCanonicalKey(key).ok).toBe(false);
  });
});

describe('versioned refs (S05-DR-049)', () => {
  it('parses the five kinds', () => {
    expect(parseContextRef('schema:scoped-quality-context@1.0.0')).toEqual({
      ok: true,
      value: { kind: 'schema', key: 'scoped-quality-context', version: '1.0.0' },
    });
    for (const ref of [
      'adapter:jira-scoped-quality@1.0.0',
      'context-contract:manufacturing.scoped-supplier-qualification@1.0.0',
      'profile:scoped-quality@1.0.0',
      'graph-query:linked-issues@2.1.0',
    ]) {
      expect(parseContextRef(ref).ok).toBe(true);
    }
  });

  it('rejects other kinds, uppercase keys and partial versions', () => {
    for (const ref of [
      'evidence:scoped-containment@1.0.0',
      'schema:Scoped@1.0.0',
      'schema:scoped@1.0',
      'schema:_scoped@1.0.0',
      `schema:${'a'.repeat(82)}@1.0.0`,
    ]) {
      expect(parseContextRef(ref).ok).toBe(false);
    }
    expect(parseContextRef('adapter:x@1.0.0', 'schema')).toEqual({
      ok: false,
      reason: 'WRONG_KIND',
    });
    expect(() => contextRef('schema', 'Bad Key', '1.0.0')).toThrow(RangeError);
  });
});

describe('external values (S05-DR-052)', () => {
  it('trims ASCII whitespace and keeps case and inner spaces', () => {
    expect(normalizeExternalValue('  SUP-ACME-SITE-01\t\r\n')).toBe('SUP-ACME-SITE-01');
    expect(normalizeExternalValue('Brake bracket 17 rev C ')).toBe('Brake bracket 17 rev C');
    expect(normalizeExternalValue('sup-acme')).not.toBe(normalizeExternalValue('SUP-ACME'));
  });

  it('keeps non-ASCII spaces', () => {
    expect(normalizeExternalValue(' SUP-1 ')).toBe(' SUP-1 ');
  });

  it('counts only stable IDs and reviewed mappings as establishing (S05-DR-051)', () => {
    expect(isEstablishingMethod('STABLE_ID_EXACT')).toBe(true);
    expect(isEstablishingMethod('REVIEWED_MAPPING')).toBe(true);
    expect(isEstablishingMethod('UNREVIEWED_CANDIDATE')).toBe(false);
  });
});
