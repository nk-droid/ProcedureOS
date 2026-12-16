import { describe, expect, it } from 'vitest';
import { ENTRIES, ENTRY_SURFACES, moduleTypeOf, resolveSurface } from '../surface.js';

const context = (type: unknown, extra: Record<string, unknown> = {}) => ({
  extension: { type, ...extra },
});

describe('resolveSurface', () => {
  it.each([
    ['workspace', 'jira:globalPage', 'UI_GLOBAL_PAGE'],
    ['workspace', 'jira:projectPage', 'UI_PROJECT_PAGE'],
    ['issue-panel', 'jira:issuePanel', 'UI_ISSUE_PANEL'],
    ['macro', 'macro', 'UI_MACRO'],
    ['macro', 'confluence:macro', 'UI_MACRO'],
    ['admin', 'jira:adminPage', 'UI_ADMIN'],
  ] as const)('maps %s on %s to %s', (entry, type, surface) => {
    expect(resolveSurface(entry, context(type))).toMatchObject({ ok: true, surface });
  });

  it('passes the project key through for the project page (validated by routing)', () => {
    expect(
      resolveSurface('workspace', context('jira:projectPage', { project: { key: 'QA' } })),
    ).toEqual({ ok: true, surface: 'UI_PROJECT_PAGE', projectKey: 'QA' });
    expect(
      resolveSurface('workspace', context('jira:globalPage', { project: { key: 'QA' } })),
    ).toEqual({ ok: true, surface: 'UI_GLOBAL_PAGE' });
  });

  it('reads the issue of an issue panel, and nothing malformed', () => {
    expect(
      resolveSurface(
        'issue-panel',
        context('jira:issuePanel', { issue: { id: '10101', key: 'QR-101' } }),
      ),
    ).toEqual({ ok: true, surface: 'UI_ISSUE_PANEL', issue: { id: '10101', key: 'QR-101' } });
    expect(
      resolveSurface(
        'issue-panel',
        context('jira:issuePanel', { issue: { id: 10101, key: 'bad key' } }),
      ),
    ).toEqual({ ok: true, surface: 'UI_ISSUE_PANEL', issue: { id: '10101' } });
    for (const issue of [undefined, null, {}, { id: 'abc' }, { id: '1; DROP' }, { id: '' }]) {
      expect(resolveSurface('issue-panel', context('jira:issuePanel', { issue }))).toEqual({
        ok: true,
        surface: 'UI_ISSUE_PANEL',
      });
    }
  });

  it('rejects unknown modules and missing or malformed contexts', () => {
    for (const ctx of [undefined, null, {}, { extension: null }, context(42), context('x:y')]) {
      expect(resolveSurface('workspace', ctx)).toEqual({ ok: false, reason: 'UNKNOWN_MODULE' });
    }
  });

  it('rejects a surface the entry does not serve', () => {
    expect(resolveSurface('macro', context('jira:globalPage'))).toEqual({
      ok: false,
      reason: 'WRONG_ENTRY',
    });
  });

  it('gives every entry at least one surface', () => {
    for (const entry of ENTRIES) expect(ENTRY_SURFACES[entry].length).toBeGreaterThan(0);
  });

  it('reads the module type defensively', () => {
    expect(moduleTypeOf(context('jira:globalPage'))).toBe('jira:globalPage');
    expect(moduleTypeOf('jira:globalPage')).toBeUndefined();
  });
});
