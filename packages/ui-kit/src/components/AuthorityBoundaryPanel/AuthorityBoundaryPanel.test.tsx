import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { renderWithIntl } from '../../../test/render.js';
import { axeViolations } from '../../../test/axe.js';
import {
  EXTERNAL_ACKNOWLEDGED,
  EXTERNAL_FAILED,
  EXTERNAL_PENDING,
  EXTERNAL_UNKNOWN_REFERENCE,
} from '../../stories/fixtures.js';
import { AuthorityBoundaryPanel } from './AuthorityBoundaryPanel.js';

const panel = (): HTMLElement => screen.getByRole('group', { name: 'Decision authority' });

describe('AuthorityBoundaryPanel (design §5.7.4)', () => {
  it.each([
    [
      'INTERNAL_ONLY',
      undefined,
      'Internal record only. ProcedureOS recorded this decision; no external purchasing or production system was updated.',
    ],
    ['EXTERNAL_PENDING', EXTERNAL_PENDING, 'Awaiting external confirmation from SAP S/4HANA.'],
    [
      'EXTERNAL_CONFIRMED',
      EXTERNAL_ACKNOWLEDGED,
      'Confirmed by SAP S/4HANA at Dec 15, 2026, 2:05 PM UTC.',
    ],
    [
      'EXTERNAL_FAILED',
      EXTERNAL_FAILED,
      'External application failed (the purchasing system rejected the supplier record). The internal decision stands; the external system was not updated.',
    ],
    [
      'EXTERNAL_UNKNOWN',
      EXTERNAL_UNKNOWN_REFERENCE,
      'External result unknown — reconciliation pending since Dec 16, 2026, 9:12 AM UTC.',
    ],
    [
      'NOT_APPLICABLE',
      { status: 'NOT_APPLICABLE', targetSystemLabel: 'None', isReferenceAdapter: false },
      'No external application configured.',
    ],
  ] as const)('renders the %s variant', (variant, external, text) => {
    renderWithIntl(
      <AuthorityBoundaryPanel
        authority={external === undefined ? 'INTERNAL_RECORD' : 'EXTERNAL_SYSTEM'}
        {...(external === undefined ? {} : { external })}
      />,
    );
    expect(panel().dataset['posAuthority']).toBe(variant);
    expect(panel().textContent).toContain(text);
  });

  it('labels the reference adapter (BND-004, S17-AC-020)', () => {
    renderWithIntl(
      <AuthorityBoundaryPanel authority="EXTERNAL_SYSTEM" external={EXTERNAL_UNKNOWN_REFERENCE} />,
    );
    expect(within(panel()).getByText('Reference adapter — not a production system')).toBeTruthy();
  });

  it('keeps failure codes inside closed technical details (S17-DR-039)', () => {
    renderWithIntl(
      <AuthorityBoundaryPanel authority="EXTERNAL_SYSTEM" external={EXTERNAL_FAILED} />,
    );
    const details = within(panel()).getByTestId('pos-technical-details');
    expect(details.hasAttribute('open')).toBe(false);
    expect(within(details).getByText('Failure code: ADAPTER_REJECTED')).toBeTruthy();
  });

  it('omits the time when none is recorded', () => {
    renderWithIntl(
      <AuthorityBoundaryPanel
        authority="EXTERNAL_SYSTEM"
        external={{ status: 'UNKNOWN', targetSystemLabel: 'SAP', isReferenceAdapter: false }}
      />,
    );
    expect(
      within(panel()).getByText('External result unknown — reconciliation pending.'),
    ).toBeTruthy();
  });

  it('ignores external details for an internal record', () => {
    renderWithIntl(
      <AuthorityBoundaryPanel authority="INTERNAL_RECORD" external={EXTERNAL_UNKNOWN_REFERENCE} />,
    );
    expect(panel().dataset['posAuthority']).toBe('INTERNAL_ONLY');
    expect(screen.queryByTestId('pos-reference-adapter')).toBeNull();
  });

  it('renders status as text with a glyph, never success-toned', () => {
    renderWithIntl(
      <AuthorityBoundaryPanel authority="EXTERNAL_SYSTEM" external={EXTERNAL_ACKNOWLEDGED} />,
    );
    const line = within(panel())
      .getByText(/Confirmed by SAP/)
      .closest('[data-pos-tone]');
    expect(line?.getAttribute('data-pos-tone')).toBe('neutral');
    expect(line?.querySelector('svg')).not.toBeNull();
  });

  it('has no axe violations', async () => {
    const { container } = renderWithIntl(
      <AuthorityBoundaryPanel authority="EXTERNAL_SYSTEM" external={EXTERNAL_FAILED} />,
    );
    expect(await axeViolations(container)).toEqual([]);
  });
});
