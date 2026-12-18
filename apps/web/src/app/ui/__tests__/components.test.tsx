/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, waitFor } from '../../../test/render.js';
import type { Rendered } from '../../../test/render.js';
import { TechnicalDetails, WhyDisclosure } from '../Disclosure.js';
import { Lozenge } from '../Lozenge.js';
import { Avatar, PersonChip, initialsOf } from '../Person.js';
import { ProgressRing, ProgressSegments } from '../Progress.js';
import { StepGroup, StepRow } from '../StepRow.js';

const forge = vi.hoisted(() => ({
  getJiraDisplayName: vi.fn<(accountId: string) => Promise<string | undefined>>(),
}));
vi.mock('../../bridge/forge.js', () => forge);

let rendered: Rendered | undefined;
afterEach(() => {
  rendered?.unmount();
  rendered = undefined;
  forge.getJiraDisplayName.mockReset();
});

async function show(ui: React.ReactNode): Promise<HTMLElement> {
  rendered = await render(
    <QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>,
  );
  return rendered.container;
}

describe('Lozenge', () => {
  it('names the state in its tone, with a default word per tone', async () => {
    const root = await show(
      <>
        <Lozenge tone="turn" bold />
        <Lozenge tone="done">Accepted</Lozenge>
        <Lozenge tone="neutral" />
      </>,
    );
    const lozenges = [...root.querySelectorAll('.pos-lozenge')];
    expect(lozenges.map((l) => l.textContent)).toEqual(['Your turn', 'Accepted', 'Later']);
    expect(lozenges[0]?.className).toBe('pos-lozenge pos-lozenge--turn pos-lozenge--bold');
    expect(lozenges[1]?.getAttribute('data-tone')).toBe('done');
  });
});

describe('ProgressRing and ProgressSegments', () => {
  it('draws the done share as an SVG arc with an accessible label', async () => {
    const root = await show(<ProgressRing done={2} total={7} />);
    const ring = root.querySelector('svg.pos-ring');
    expect(ring?.getAttribute('role')).toBe('img');
    expect(ring?.getAttribute('aria-label')).toBe('2 of 7 done');
    expect(ring?.textContent).toBe('2/7');
    const dash = root.querySelector('.pos-ring__value')?.getAttribute('stroke-dasharray') ?? '';
    const [arc, circumference] = dash.split(' ').map(Number);
    expect((arc ?? 0) / (circumference ?? 1)).toBeCloseTo(2 / 7, 2);
    expect(root.querySelector('[style]')).toBeNull();
  });

  it('draws no arc at zero and clamps done to the total', async () => {
    const root = await show(
      <>
        <ProgressRing done={0} total={3} />
        <ProgressRing done={9} total={3} label="All done" />
      </>,
    );
    const rings = root.querySelectorAll('svg.pos-ring');
    expect(rings[0]?.querySelector('.pos-ring__value')).toBeNull();
    expect(rings[1]?.getAttribute('aria-label')).toBe('All done');
    expect(rings[1]?.textContent).toBe('3/3');
  });

  it('gives each segment its state class', async () => {
    const root = await show(<ProgressSegments segments={['done', 'done', 'current', 'todo']} />);
    const bar = root.querySelector('.pos-segments');
    expect(bar?.getAttribute('aria-label')).toBe('2 of 4 done');
    expect([...root.querySelectorAll('.pos-segments__seg')].map((s) => s.className)).toEqual([
      'pos-segments__seg pos-segments__seg--done',
      'pos-segments__seg pos-segments__seg--done',
      'pos-segments__seg pos-segments__seg--current',
      'pos-segments__seg pos-segments__seg--todo',
    ]);
  });
});

describe('Avatar and PersonChip', () => {
  it('takes two initials from a name and ? without one', async () => {
    expect(initialsOf('Priya Nair')).toBe('PN');
    expect(initialsOf('dana  whitfield-smith jr')).toBe('DW');
    expect(initialsOf(undefined)).toBe('?');
    const root = await show(<Avatar name="Marco Ruiz" size="small" />);
    expect(root.querySelector('.pos-avatar')?.textContent).toBe('MR');
    expect(root.querySelector('.pos-avatar')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('shows the Jira display name, never the account ID', async () => {
    forge.getJiraDisplayName.mockResolvedValue('Dana Whitfield');
    const root = await show(<PersonChip accountId="557058:dana" detail="Quality reviewer" />);
    await waitFor(() => {
      expect(root.querySelector('.pos-person__name')?.textContent).toBe('Dana Whitfield');
    });
    expect(root.querySelector('.pos-avatar')?.textContent).toBe('DW');
    expect(root.querySelector('.pos-person__detail')?.textContent).toBe('Quality reviewer');
    expect(root.textContent).not.toContain('557058');
  });

  it('falls back to "Jira user" when Jira returns no name, and shows plain names as given', async () => {
    forge.getJiraDisplayName.mockResolvedValue(undefined);
    const root = await show(
      <>
        <PersonChip accountId="557058:gone" />
        <PersonChip name="Finance approvers" detail="Jira group" />
      </>,
    );
    await waitFor(() => {
      expect(root.querySelector('.pos-person__name')?.textContent).toBe('Jira user');
    });
    expect(root.textContent).not.toContain('557058');
    expect(root.querySelectorAll('.pos-person__name')[1]?.textContent).toBe('Finance approvers');
  });
});

describe('StepRow and StepGroup', () => {
  it('shows a done check, a ring otherwise, one detail line and the lozenge', async () => {
    const root = await show(
      <StepGroup title="Before the decision" count="1 of 2 done">
        <StepRow tone="done" title="Supplier identity" detail="Accepted" data={{ key: 'a' }} />
        <StepRow tone="waiting" title="Finance approval" detail="Finance approvers" />
      </StepGroup>,
    );
    expect(root.querySelector('h3.pos-eyebrow')?.textContent).toBe('Before the decision');
    expect(root.querySelector('.pos-stage__count')?.textContent).toBe('1 of 2 done');
    const rows = [...root.querySelectorAll('ol.pos-steps > li.pos-step')];
    expect(rows.map((row) => row.getAttribute('data-state'))).toEqual(['done', 'waiting']);
    expect(rows[0]?.getAttribute('data-key')).toBe('a');
    expect(rows[0]?.querySelector('.pos-step__icon--done svg')).not.toBeNull();
    expect(rows[1]?.querySelector('.pos-step__icon--waiting svg')).toBeNull();
    expect(rows[1]?.querySelector('.pos-lozenge')?.textContent).toBe('Waiting');
    expect(rows[1]?.querySelector('.pos-step__detail')?.textContent).toBe('Finance approvers');
  });

  it("opens the viewer's turn into a card with its body and action", async () => {
    const root = await show(
      <StepGroup title="Now">
        <StepRow
          tone="turn"
          title="Containment"
          expanded
          actions={<button type="button">Add evidence</button>}
        >
          <p>Show the suspect stock is held.</p>
        </StepRow>
      </StepGroup>,
    );
    const card = root.querySelector('.pos-step--expanded .pos-step__card');
    expect(card?.textContent).toContain('Show the suspect stock is held.');
    expect(card?.querySelector('.pos-step__actions button')?.textContent).toBe('Add evidence');
    expect(card?.querySelector('.pos-lozenge--bold')?.textContent).toBe('Your turn');
  });
});

describe('TechnicalDetails and WhyDisclosure', () => {
  it('fold ids and reasoning behind closed native disclosures', async () => {
    const root = await show(
      <>
        <TechnicalDetails>
          <code>run_01J</code>
        </TechnicalDetails>
        <WhyDisclosure testId="why">Because the SOP says so.</WhyDisclosure>
      </>,
    );
    const technical = root.querySelector('details[data-testid="technical-details"]');
    expect(technical?.hasAttribute('open')).toBe(false);
    expect(technical?.querySelector('summary')?.textContent).toBe('Technical details');
    expect(root.querySelector('details[data-testid="why"] summary')?.textContent).toBe('Why?');
  });
});
