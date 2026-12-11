import { describe, expect, it } from 'vitest';
import { CANONICAL_ENUMS } from '@procedureos/contracts';
import type { CoverageState, Instant } from '@procedureos/contracts';
import { testIntl } from '../../test/intl.js';
import {
  COVERAGE_JIRA_COMPLETE,
  FACT_CONFLICT_SITE_CERT,
  FACT_KNOWN_NCR,
  FACT_RESTRICTED,
  FACT_STALE_SITE_CERT,
  FACT_UNKNOWN_SITE_CERT,
} from '../stories/traceFixtures.js';
import type { FactValueView, FactView } from '../views/trace.js';
import { formatPresentedMessage, listEmpty, renderFact } from './renderFact.js';

const intl = testIntl();
const text = (fact: FactView): string =>
  formatPresentedMessage(intl, renderFact(intl, fact).message);
const known = (value: FactValueView): FactView => ({ restricted: false, state: 'known', value });

/** Text that would read as "nothing found" or a negative answer (S17-DR-027). */
const NEGATIVE_READING = /^(none|no|0|false|no issues|no open issues)\b/i;

describe('renderFact (design §5.7.2)', () => {
  it('renders a known value as plain text with its provenance', () => {
    const presentation = renderFact(intl, FACT_KNOWN_NCR);
    expect(presentation).toMatchObject({ state: 'known', tone: 'neutral', icon: null });
    expect(text(FACT_KNOWN_NCR)).toBe('NCR-204 (open)');
    expect(presentation.provenance).toEqual({
      queryMethod: 'TEAMWORK_GRAPH',
      verificationStatus: 'VERIFIED_BY_AUTHORITATIVE_SOURCE',
      provenanceClass: 'AUTHORITATIVE_SOURCE',
      accessContext: 'INVOKING_USER',
    });
  });

  it.each([
    ['a number', known({ kind: 'NUMBER', value: 1250 }), '1,250'],
    ['a number with unit', known({ kind: 'NUMBER', value: 2.5, unit: 'mm' }), '2.5 mm'],
    ['a known zero', known({ kind: 'NUMBER', value: 0 }), '0'],
    ['true', known({ kind: 'BOOLEAN', value: true }), 'Yes'],
    ['a known false', known({ kind: 'BOOLEAN', value: false }), 'No'],
    [
      'an instant',
      known({ kind: 'INSTANT', value: '2026-12-15T14:05:00.000Z' as Instant }),
      'Dec 15, 2026, 2:05 PM UTC',
    ],
    [
      'a server message',
      known({ kind: 'MESSAGE', message: { messageKey: 'pos.fixture.restriction.volumeLimit' } }),
      'Volume limit',
    ],
  ] as const)('formats %s', (_case, fact, expected) => {
    expect(text(fact)).toBe(expected);
  });

  it('gives an unknown fact its typed reason (F-UNKNOWN, S17-AC-017)', () => {
    expect(renderFact(intl, FACT_UNKNOWN_SITE_CERT)).toMatchObject({
      state: 'unknown',
      tone: 'warning',
      icon: 'unknown',
      provenance: null,
    });
    expect(text(FACT_UNKNOWN_SITE_CERT)).toBe(
      'Unknown — the certification registry did not respond',
    );
  });

  it('names when a stale fact was checked, as an instant', () => {
    const presentation = renderFact(intl, FACT_STALE_SITE_CERT);
    expect(presentation.message.instants).toEqual({ checkedAt: '2026-12-14T09:30:00.000Z' });
    expect(text(FACT_STALE_SITE_CERT)).toBe('Stale — checked Dec 14, 2026, 9:30 AM UTC');
  });

  it('flags conflicting sources', () => {
    expect(renderFact(intl, FACT_CONFLICT_SITE_CERT).tone).toBe('warning');
    expect(text(FACT_CONFLICT_SITE_CERT)).toBe(
      'Conflicting values — the sources disagree and need review',
    );
  });

  it('names only the role to contact for a restricted fact (CDR-014)', () => {
    expect(renderFact(intl, FACT_RESTRICTED)).toMatchObject({
      state: 'restricted',
      icon: 'locked',
      provenance: null,
    });
    expect(text(FACT_RESTRICTED)).toBe(
      'Restricted — contact Supplier quality engineer for access.',
    );
    expect(text({ restricted: true })).toBe('Restricted — you do not have access to this fact.');
  });

  it('reads a fact state from a newer server as unknown', () => {
    const fact = { restricted: false, state: 'disputed' } as unknown as FactView;
    expect(renderFact(intl, fact)).toMatchObject({ state: 'unknown', tone: 'warning' });
    expect(text(fact)).toBe('Unknown — unrecognized fact state (disputed)');
  });

  it('never renders unknown, stale, conflict or restricted as none, 0, false or success (S17-AC-017)', () => {
    const facts: readonly FactView[] = [
      FACT_UNKNOWN_SITE_CERT,
      FACT_STALE_SITE_CERT,
      FACT_CONFLICT_SITE_CERT,
      FACT_RESTRICTED,
      { restricted: true },
      { restricted: false, state: 'other' } as unknown as FactView,
    ];
    const readings = facts.map((fact) => ({
      tone: renderFact(intl, fact).tone,
      text: text(fact),
    }));
    expect(readings.filter(({ text: value }) => NEGATIVE_READING.test(value))).toEqual([]);
    expect(readings.filter(({ tone }) => tone === 'success')).toEqual([]);
    expect(
      CANONICAL_ENUMS.FactState.filter((state) => state !== 'known').every((state) =>
        facts.some((fact) => !fact.restricted && fact.state === state),
      ),
    ).toBe(true);
  });
});

describe('listEmpty (design §5.7.2)', () => {
  it('says "none recorded" only within a complete declared scope, and names the scope', () => {
    expect(listEmpty(intl, COVERAGE_JIRA_COMPLETE)).toEqual({
      tone: 'neutral',
      icon: 'information',
      text: 'None recorded within NCR project, issues updated in the last 24 months',
    });
  });

  it.each(
    CANONICAL_ENUMS.CoverageState.filter((state) => state !== 'COMPLETE_WITHIN_DECLARED_SCOPE'),
  )('is "not established" for %s coverage', (state) => {
    const presentation = listEmpty(intl, { ...COVERAGE_JIRA_COMPLETE, state });
    expect(presentation.tone).toBe('warning');
    expect(presentation.text).toMatch(/^Not established — coverage: /);
    expect(presentation.text).not.toMatch(NEGATIVE_READING);
  });

  it('names the coverage state', () => {
    expect(listEmpty(intl, { ...COVERAGE_JIRA_COMPLETE, state: 'ACCESS_LIMITED' }).text).toBe(
      'Not established — coverage: Access limited',
    );
  });

  it('is "not established" without coverage or with an unrecognized state', () => {
    expect(listEmpty(intl, undefined)).toEqual({
      tone: 'warning',
      icon: 'unknown',
      text: 'Not established — no source coverage was reported',
    });
    const state = 'PARTIALLY_INDEXED' as CoverageState;
    expect(listEmpty(intl, { ...COVERAGE_JIRA_COMPLETE, state }).text).toBe(
      'Not established — coverage: Unrecognized status (PARTIALLY_INDEXED)',
    );
  });
});
