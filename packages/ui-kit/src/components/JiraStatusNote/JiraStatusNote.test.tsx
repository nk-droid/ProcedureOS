import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithIntl } from '../../../test/render.js';
import { axeViolations } from '../../../test/axe.js';
import { JiraStatusNote } from './JiraStatusNote.js';

describe('JiraStatusNote (S17-DR-035)', () => {
  it('labels Jira status as work tracking that does not complete controls', () => {
    renderWithIntl(<JiraStatusNote issueKey="QA-88" statusName="Done" statusCategory="DONE" />);
    expect(screen.getByTestId('pos-jira-status-note').textContent).toBe(
      'Jira status (work tracking) for QA-88: Done. This does not complete ProcedureOS controls.',
    );
  });

  it('stays neutral even when the Jira issue is done', () => {
    renderWithIntl(<JiraStatusNote issueKey="QA-88" statusName="Done" statusCategory="DONE" />);
    const note = screen.getByTestId('pos-jira-status-note');
    expect(note.querySelector('[data-pos-tone]')?.getAttribute('data-pos-tone')).toBe('neutral');
  });

  it('has no axe violations', async () => {
    const { container } = renderWithIntl(
      <JiraStatusNote issueKey="QA-91" statusName="In Progress" statusCategory="IN_PROGRESS" />,
    );
    expect(await axeViolations(container)).toEqual([]);
  });
});
