import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithIntl } from '../../../test/render.js';
import { axeViolations } from '../../../test/axe.js';
import {
  EXPLANATION_ALL_RESTRICTED,
  EXPLANATION_FULL,
  EXPLANATION_PARTIAL,
} from '../../stories/traceFixtures.js';
import { assertNoSuccessToneWhen } from '../../testing/successTone.js';
import type {
  ContactRoleRef,
  ExplanationNodeKind,
  PermissionFilteredExplanationView,
  RestrictedExplanationNodeView,
} from '../../views/trace.js';
import { DecisionTrace } from './DecisionTrace.js';

const noop = (): void => undefined;

/** Kind labels of the nodes a sighted user can see, in document order. */
function visibleKinds(): string[] {
  return screen
    .getAllByTestId('pos-trace-node')
    .filter((node) => node.closest('[hidden]') === null)
    .map((node) => node.dataset['posKind'] ?? '');
}

async function expandAll(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  for (;;) {
    const collapsed = screen
      .queryAllByRole('button', { expanded: false })
      .filter((button) => button.hasAttribute('aria-controls'));
    const next = collapsed[0];
    if (next === undefined) return;
    await user.click(next);
  }
}

describe('DecisionTrace', () => {
  it('opens the decision and its first supporting node by default', () => {
    renderWithIntl(<DecisionTrace explanation={EXPLANATION_FULL} onNavigate={noop} />);
    expect(screen.getByRole('region', { name: 'Reasoning' })).toBeTruthy();
    expect(visibleKinds()).toEqual(['DECISION', 'EVIDENCE_ASSESSMENT']);
  });

  it('starts collapsed at depth 0', () => {
    renderWithIntl(
      <DecisionTrace explanation={EXPLANATION_FULL} defaultExpandedDepth={0} onNavigate={noop} />,
    );
    expect(visibleKinds()).toEqual(['DECISION']);
    const toggle = screen.getByRole('button', { expanded: false });
    const controlled = document.getElementById(toggle.getAttribute('aria-controls') ?? '');
    expect(controlled?.hidden).toBe(true);
  });

  it('expands the full chain with links and times for permitted sources (S17-AC-014)', async () => {
    const user = userEvent.setup();
    const { container } = renderWithIntl(
      <DecisionTrace explanation={EXPLANATION_FULL} onNavigate={noop} />,
    );
    await expandAll(user);
    expect(visibleKinds()).toEqual([
      'DECISION',
      'EVIDENCE_ASSESSMENT',
      'OBLIGATION',
      'RULE',
      'CLAUSE',
      'FACT',
    ]);
    expect(screen.getByRole('link', { name: 'SOP-12 Supplier castings, §4.2' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Rule R-17 (version 3)' })).toBeTruthy();
    expect(screen.getByText('NCR-204 (open)')).toBeTruthy();
    expect(container.querySelectorAll('time').length).toBeGreaterThanOrEqual(3);
    expect(
      screen
        .getByText(/Evaluated/)
        .querySelector('time')
        ?.getAttribute('dateTime'),
    ).toBe('2026-12-16T09:12:30.000Z');
  });

  it('toggles from the keyboard and reports the state with aria-expanded', async () => {
    const user = userEvent.setup();
    renderWithIntl(
      <DecisionTrace explanation={EXPLANATION_FULL} defaultExpandedDepth={0} onNavigate={noop} />,
    );
    const toggle = screen.getByRole('button', { name: /^Decision:/ });
    await user.tab();
    expect(document.activeElement).toBe(toggle);
    await user.keyboard('{Enter}');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(visibleKinds()).toEqual(['DECISION', 'EVIDENCE_ASSESSMENT']);
    await user.keyboard(' ');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(visibleKinds()).toEqual(['DECISION']);
  });

  it('routes a plain click through onNavigate but leaves modified clicks to the browser', async () => {
    const user = userEvent.setup();
    const onNavigate = vi.fn();
    renderWithIntl(<DecisionTrace explanation={EXPLANATION_FULL} onNavigate={onNavigate} />);
    await expandAll(user);
    const link = screen.getByRole('link', { name: 'Rule R-17 (version 3)' });
    expect(link.getAttribute('href')).toBe('/rules/rul_ncr_xray');
    await user.click(link);
    expect(onNavigate).toHaveBeenCalledWith({
      href: '/rules/rul_ncr_xray',
      label: 'Rule R-17 (version 3)',
    });
    onNavigate.mockClear();
    await user.keyboard('{Control>}');
    await user.click(link);
    await user.keyboard('{/Control}');
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it('renders a restricted node as a placeholder naming the contact role (CDR-014)', async () => {
    const user = userEvent.setup();
    renderWithIntl(<DecisionTrace explanation={EXPLANATION_PARTIAL} onNavigate={noop} />);
    await expandAll(user);
    const restricted = screen
      .getAllByTestId('pos-trace-node')
      .filter((node) => node.dataset['posRestricted'] === 'true');
    expect(restricted).toHaveLength(1);
    const [node] = restricted;
    expect(node?.textContent).toBe(
      'Fact:Restricted — you do not have access to this item. Contact Supplier quality engineer for details.',
    );
    expect(within(node!).queryByRole('link')).toBeNull();
    expect(within(node!).queryByRole('button')).toBeNull();
    expect(node?.querySelector('time')).toBeNull();
  });

  it('types restricted nodes so they cannot carry a title, excerpt, link, time or children', () => {
    expectTypeOf<RestrictedExplanationNodeView>().toEqualTypeOf<{
      readonly nodeId: string;
      readonly kind: ExplanationNodeKind;
      readonly restricted: true;
      readonly contactRole?: ContactRoleRef;
    }>();
  });

  it('shows an unknown fact as typed unknown, never as none or success (S17-AC-017)', async () => {
    const user = userEvent.setup();
    const { container } = renderWithIntl(
      <DecisionTrace explanation={EXPLANATION_PARTIAL} onNavigate={noop} />,
    );
    await expandAll(user);
    const fact = screen
      .getAllByTestId('pos-fact')
      .find((element) => element.dataset['posFactState'] === 'unknown');
    expect(fact?.textContent).toBe('Unknown — the certification registry did not respond');
    expect(container.textContent).not.toMatch(/No open issues|None recorded/);
    assertNoSuccessToneWhen('a fact is unknown', container);
  });

  it('labels the query method of each node (Teamwork Graph, direct source, human provided)', () => {
    const explanation: PermissionFilteredExplanationView = {
      ...EXPLANATION_FULL,
      nodes: (['TEAMWORK_GRAPH', 'DIRECT_SOURCE_API', 'HUMAN_PROVIDED'] as const).map(
        (queryMethod) => ({
          nodeId: queryMethod,
          kind: 'FACT',
          restricted: false,
          text: { messageKey: 'pos.fixture.trace.factNcr' },
          queryMethod,
        }),
      ),
    };
    renderWithIntl(<DecisionTrace explanation={explanation} onNavigate={noop} />);
    const methods = screen
      .getAllByTestId('pos-provenance')
      .map((list) => within(list).getByTestId('pos-status-badge').textContent);
    expect(methods).toEqual(['Teamwork Graph', 'Direct source', 'Human provided']);
    expect(screen.getAllByText('Query method')).toHaveLength(3);
  });

  it('shows only an action-oriented message when no node is permitted', () => {
    const { container } = renderWithIntl(
      <DecisionTrace explanation={EXPLANATION_ALL_RESTRICTED} onNavigate={noop} />,
    );
    const region = screen.getByRole('region', { name: 'Reasoning' });
    expect(screen.getByTestId('pos-trace-no-access').textContent).toBe(
      'You do not have access to the sources behind this decision. Contact Supplier quality engineer to review its reasoning.',
    );
    expect(within(region).queryByRole('list')).toBeNull();
    expect(screen.queryByTestId('pos-technical-details')).toBeNull();
    expect(container.querySelector('time')).toBeNull();
  });

  it('falls back to the administrator without a contact role or any node', () => {
    renderWithIntl(
      <DecisionTrace explanation={{ ...EXPLANATION_FULL, nodes: [] }} onNavigate={noop} />,
    );
    expect(screen.getByTestId('pos-trace-no-access').textContent).toBe(
      'You do not have access to the sources behind this decision. Ask your ProcedureOS administrator who can review its reasoning.',
    );
  });

  it('keeps the decision ID and revisions in closed technical details', () => {
    renderWithIntl(<DecisionTrace explanation={EXPLANATION_FULL} onNavigate={noop} />);
    const details = screen.getByTestId('pos-technical-details');
    expect(details.hasAttribute('open')).toBe(false);
    expect(details.textContent).toContain('Decision ID: dec_01JF4A7Q2V8M3K9X5T6R1N0P2C');
    expect(details.textContent).toContain('Decision revision: 7');
    expect(details.textContent).toContain('Obligation revision: 3');
  });

  it('labels a node kind from a newer server instead of hiding it', () => {
    const explanation = {
      ...EXPLANATION_FULL,
      nodes: [
        {
          nodeId: 'x',
          kind: 'SIMULATION',
          restricted: false,
          text: { messageKey: 'pos.fixture.trace.decision' },
        },
      ],
    } as unknown as PermissionFilteredExplanationView;
    renderWithIntl(<DecisionTrace explanation={explanation} onNavigate={noop} />);
    expect(screen.getByText('Unrecognized item (SIMULATION):')).toBeTruthy();
  });

  it.each([
    ['fully expanded', EXPLANATION_FULL],
    ['with restricted and unknown nodes', EXPLANATION_PARTIAL],
  ])('has no axe violations %s', async (_case, explanation) => {
    const user = userEvent.setup();
    const { container } = renderWithIntl(
      <DecisionTrace explanation={explanation} onNavigate={noop} />,
    );
    await expandAll(user);
    expect(await axeViolations(container)).toEqual([]);
  });
});
