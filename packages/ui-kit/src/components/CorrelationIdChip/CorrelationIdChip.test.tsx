import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithIntl } from '../../../test/render.js';
import { axeViolations } from '../../../test/axe.js';
import { CorrelationIdChip } from './CorrelationIdChip.js';

const id = 'cor_01JF3Z8K2Q9W4X7Y6V5T3R1N0M';

describe('CorrelationIdChip', () => {
  it('shows the ID and a labelled copy button', () => {
    renderWithIntl(<CorrelationIdChip correlationId={id} />);
    expect(screen.getByText(id).tagName).toBe('CODE');
    expect(screen.getByRole('button', { name: 'Copy correlation ID' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('');
  });

  it('copies with the keyboard and confirms in the live region', async () => {
    const user = userEvent.setup();
    const copyText = vi.fn(() => Promise.resolve());
    renderWithIntl(<CorrelationIdChip correlationId={id} copyText={copyText} />);
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button'));
    await user.keyboard('{Enter}');
    expect(copyText).toHaveBeenCalledWith(id);
    expect(await screen.findByText('Correlation ID copied')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('Correlation ID copied');
  });

  it('writes to the system clipboard by default', async () => {
    const user = userEvent.setup();
    renderWithIntl(<CorrelationIdChip correlationId={id} />);
    await user.click(screen.getByRole('button', { name: 'Copy correlation ID' }));
    expect(await screen.findByText('Correlation ID copied')).toBeTruthy();
    expect(await navigator.clipboard.readText()).toBe(id);
  });

  it('says so when the clipboard is blocked', async () => {
    const user = userEvent.setup();
    renderWithIntl(
      <CorrelationIdChip
        correlationId={id}
        copyText={() => Promise.reject(new Error('blocked'))}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Copy correlation ID' }));
    expect(
      await screen.findByText('Copy failed. Select the ID and copy it manually.'),
    ).toBeTruthy();
  });

  it('has no axe violations', async () => {
    const { container } = renderWithIntl(<CorrelationIdChip correlationId={id} />);
    expect(await axeViolations(container)).toEqual([]);
  });
});
