import { describe, expect, it } from 'vitest';
import type { FindingEffectiveness } from '@procedureos/contracts';
import { screen, within } from '@testing-library/react';
import { renderWithIntl } from '../../../test/render.js';
import { axeViolations } from '../../../test/axe.js';
import { FINDING_CAPA_88, FINDING_NCR_204 } from '../../stories/fixtures.js';
import { assertNoSuccessToneWhen } from '../../testing/successTone.js';
import { FindingStateGrid } from './FindingStateGrid.js';

function fields(): Partial<Record<string, string>> {
  const list = screen.getByTestId('pos-finding-states');
  const terms = within(list).getAllByRole('term');
  const details = within(list).getAllByRole('definition');
  return Object.fromEntries(
    terms.map((term, index) => [term.textContent, details[index]?.textContent ?? '']),
  );
}

describe('FindingStateGrid (QLF-005)', () => {
  it('shows four separately labelled states plus applicability with its reason', () => {
    renderWithIntl(<FindingStateGrid finding={FINDING_NCR_204} />);
    expect(
      screen.getByRole('region', { name: 'NCR-204: Porosity in HB-200 housing wall' }),
    ).toBeTruthy();
    expect(fields()).toEqual({
      Disposition: 'Dispositioned',
      Containment: 'Contained',
      'Corrective action': 'In progress',
      Effectiveness: 'Pending verification',
      Applicability: 'ApplicableSame part revision and supplier site as this scope.',
    });
  });

  it('never summarizes a closed Jira action with pending effectiveness as "Closed"', () => {
    const { container } = renderWithIntl(<FindingStateGrid finding={FINDING_CAPA_88} />);
    const values = fields();
    expect(values['Disposition']).toBe('Closed');
    expect(values['Effectiveness']).toBe('Pending verification');
    expect(values['Corrective action']).toBe(
      'ImplementedJira status (work tracking) for QA-88: Done. This does not complete ProcedureOS controls.',
    );
    expect(screen.getAllByText('Closed')).toHaveLength(1);
    expect(screen.getByRole('heading').textContent).toBe('CAPA-88: Revise the degassing procedure');
    assertNoSuccessToneWhen('effectiveness is pending verification', container);
  });

  it('falls back to a generic heading without a source key or title', () => {
    renderWithIntl(
      <FindingStateGrid
        finding={{
          findingId: 'qfd_unkeyed',
          disposition: 'OPEN',
          containment: 'NOT_STARTED',
          correctiveAction: 'NOT_STARTED',
          effectiveness: 'NOT_REQUIRED',
          applicability: 'UNRESOLVED',
        }}
      />,
    );
    expect(screen.getByRole('heading').textContent).toBe('Quality finding');
  });

  it('names a state value from a newer server', () => {
    const effectiveness = 'REVERIFY' as FindingEffectiveness;
    renderWithIntl(<FindingStateGrid finding={{ ...FINDING_NCR_204, effectiveness }} />);
    expect(fields()['Effectiveness']).toBe('Unrecognized status (REVERIFY)');
  });

  it('keeps the finding ID in closed technical details', () => {
    renderWithIntl(<FindingStateGrid finding={FINDING_NCR_204} />);
    const details = screen.getByTestId('pos-technical-details');
    expect(details.hasAttribute('open')).toBe(false);
    expect(details.textContent).toContain('Finding ID: qfd_ncr204');
  });

  it('has no axe violations', async () => {
    const { container } = renderWithIntl(<FindingStateGrid finding={FINDING_CAPA_88} />);
    expect(await axeViolations(container)).toEqual([]);
  });
});
