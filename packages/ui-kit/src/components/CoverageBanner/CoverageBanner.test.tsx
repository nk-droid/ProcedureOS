import { describe, expect, it } from 'vitest';
import { CANONICAL_ENUMS } from '@procedureos/contracts';
import type { CoverageState } from '@procedureos/contracts';
import { screen, within } from '@testing-library/react';
import { renderWithIntl } from '../../../test/render.js';
import { axeViolations } from '../../../test/axe.js';
import {
  COVERAGE_CONFLUENCE_COMPLETE,
  COVERAGE_JIRA_COMPLETE,
  COVERAGE_REGISTRY_UNAVAILABLE,
} from '../../stories/traceFixtures.js';
import { assertNoSuccessToneWhen } from '../../testing/successTone.js';
import { CoverageBanner } from './CoverageBanner.js';

const NOT_ESTABLISHED = 'Context not fully established';
const banner = (): HTMLElement => screen.getByRole('region', { name: 'Context coverage' });

describe('CoverageBanner', () => {
  it('states complete coverage only within each declared scope', () => {
    const { container } = renderWithIntl(
      <CoverageBanner sources={[COVERAGE_JIRA_COMPLETE, COVERAGE_CONFLUENCE_COMPLETE]} />,
    );
    expect(banner().dataset['posTone']).toBe('information');
    expect(screen.getByTestId('pos-coverage-summary').textContent).toBe(
      'Each source below was searched completely within its declared scope. Nothing outside those scopes was checked.',
    );
    expect(container.textContent).not.toContain(NOT_ESTABLISHED);
    assertNoSuccessToneWhen('coverage is complete within scope', container);
  });

  it('lists each source with its coverage, declared scope and access context', () => {
    renderWithIntl(<CoverageBanner sources={[COVERAGE_JIRA_COMPLETE]} />);
    const [source] = within(screen.getByRole('list', { name: 'Sources' })).getAllByRole('listitem');
    expect(within(source!).getByText('Jira — NCR project')).toBeTruthy();
    const badges = within(source!)
      .getAllByTestId('pos-status-badge')
      .map((badge) => badge.textContent);
    expect(badges).toEqual(['Complete within declared scope', 'Your access']);
    expect(
      within(source!).getByText('NCR project, issues updated in the last 24 months'),
    ).toBeTruthy();
  });

  it.each(
    CANONICAL_ENUMS.CoverageState.filter((state) => state !== 'COMPLETE_WITHIN_DECLARED_SCOPE'),
  )('warns "Context not fully established" when a source is %s', (state) => {
    renderWithIntl(
      <CoverageBanner sources={[COVERAGE_JIRA_COMPLETE, { ...COVERAGE_JIRA_COMPLETE, state }]} />,
    );
    expect(banner().dataset['posTone']).toBe('warning');
    const summary = screen.getByTestId('pos-coverage-summary');
    expect(summary.textContent).toBe(NOT_ESTABLISHED);
    expect(summary.dataset['posTone']).toBe('warning');
  });

  it('warns when no source was checked, rather than implying nothing was found', () => {
    renderWithIntl(<CoverageBanner sources={[]} />);
    expect(screen.getByTestId('pos-coverage-summary').textContent).toBe(NOT_ESTABLISHED);
    expect(screen.getByText('No sources were checked for this context.')).toBeTruthy();
  });

  it('treats a coverage state from a newer server as not established', () => {
    const state = 'PARTIALLY_INDEXED' as CoverageState;
    renderWithIntl(<CoverageBanner sources={[{ ...COVERAGE_JIRA_COMPLETE, state }]} />);
    expect(screen.getByTestId('pos-coverage-summary').textContent).toBe(NOT_ESTABLISHED);
    expect(screen.getByText('Unrecognized status (PARTIALLY_INDEXED)')).toBeTruthy();
  });

  it('has no axe violations', async () => {
    const { container } = renderWithIntl(
      <CoverageBanner sources={[COVERAGE_JIRA_COMPLETE, COVERAGE_REGISTRY_UNAVAILABLE]} />,
    );
    expect(await axeViolations(container)).toEqual([]);
  });
});
