import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { CANONICAL_ENUMS } from '@procedureos/contracts';
import { renderWithIntl } from '../../../test/render.js';
import { axeViolations } from '../../../test/axe.js';
import { DataOriginLabel } from './DataOriginLabel.js';

describe('DataOriginLabel', () => {
  it.each([
    ['SYNTHETIC', 'Synthetic sample data'],
    ['SANDBOX', 'Sandbox'],
    ['RETROSPECTIVE', 'Retrospective'],
  ] as const)('labels %s as "%s"', (origin, text) => {
    renderWithIntl(<DataOriginLabel origin={origin} />);
    expect(screen.getByTestId('pos-data-origin').textContent).toBe(text);
  });

  it('renders nothing for LIVE records by default', () => {
    const { container } = renderWithIntl(<DataOriginLabel origin="LIVE" />);
    expect(container.textContent).toBe('');
  });

  it('renders LIVE when mode is always', () => {
    renderWithIntl(<DataOriginLabel origin="LIVE" mode="always" />);
    expect(screen.getByTestId('pos-data-origin').textContent).toBe('Live');
  });

  it('puts the namespace in the accessible text', () => {
    renderWithIntl(<DataOriginLabel origin="SYNTHETIC" namespace="demo-acme" />);
    expect(screen.getByTestId('pos-data-origin').textContent).toBe(
      'Synthetic sample data (namespace demo-acme)',
    );
  });

  it('distinguishes RETROSPECTIVE from SYNTHETIC by tone and text', () => {
    renderWithIntl(
      <>
        <DataOriginLabel origin="RETROSPECTIVE" />
        <DataOriginLabel origin="SYNTHETIC" />
      </>,
    );
    const [retrospective, synthetic] = screen.getAllByTestId('pos-data-origin');
    expect(retrospective?.dataset['posTone']).not.toBe(synthetic?.dataset['posTone']);
    expect(retrospective?.textContent).not.toBe(synthetic?.textContent);
  });

  it('never uses the success tone for any origin', () => {
    renderWithIntl(
      <>
        {CANONICAL_ENUMS.DataOrigin.map((origin) => (
          <DataOriginLabel key={origin} origin={origin} mode="always" />
        ))}
      </>,
    );
    for (const label of screen.getAllByTestId('pos-data-origin')) {
      expect(label.dataset['posTone']).not.toBe('success');
    }
  });

  it('has no axe violations', async () => {
    const { container } = renderWithIntl(
      <DataOriginLabel origin="SYNTHETIC" namespace="demo-acme" />,
    );
    expect(await axeViolations(container)).toEqual([]);
  });
});
