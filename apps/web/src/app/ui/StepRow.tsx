import type { ReactNode } from 'react';
import { Lozenge } from './Lozenge.js';
import type { StateTone } from './Lozenge.js';

/*
 * Step rows: four states, one shape (style guide). A state icon (a filled check when done, a ring
 * in the state's colour otherwise), the title, one detail line and a lozenge. The viewer's own
 * step opens into a card with its body and action, so the next action is the most prominent thing
 * on the screen (design rule 1).
 *
 *   <StepGroup title="Before the decision" count="2 of 5 done">
 *     <StepRow tone="done" title="Supplier identity" detail="Accepted · 21:40" />
 *     <StepRow tone="turn" title="Containment" expanded actions={<button …/>}>…</StepRow>
 *   </StepGroup>
 */

export type StepRowProps = {
  readonly tone: StateTone;
  readonly title: ReactNode;
  /** One line under the title: who, when, or what it waits for. */
  readonly detail?: ReactNode;
  /** Lozenge label; defaults to the tone's word. */
  readonly status?: ReactNode;
  /** Opens the row into a card (use for the viewer's turn), showing `children` and `actions`. */
  readonly expanded?: boolean;
  readonly children?: ReactNode;
  /** The action slot at the bottom of an expanded row. */
  readonly actions?: ReactNode;
  /** `data-*` attributes for the row, without the prefix: `{ obligation: 'containment' }`. */
  readonly data?: Readonly<Record<string, string>>;
};

function StateIcon({ tone }: { tone: StateTone }): React.JSX.Element {
  return (
    <span className={`pos-step__icon pos-step__icon--${tone}`} aria-hidden="true">
      {tone === 'done' ? (
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" focusable="false">
          <path
            className="pos-step__check"
            d="M2.5 6.2l2.3 2.3 4.7-5"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      ) : null}
    </span>
  );
}

export function StepRow({
  tone,
  title,
  detail,
  status,
  expanded = false,
  children,
  actions,
  data = {},
}: StepRowProps): React.JSX.Element {
  const attributes = Object.fromEntries(
    Object.entries(data).map(([key, value]) => [`data-${key}`, value]),
  );
  const lozenge = (
    <Lozenge tone={tone} bold={expanded}>
      {status}
    </Lozenge>
  );
  return (
    <li
      className={`pos-step pos-step--${tone}${expanded ? ' pos-step--expanded' : ''}`}
      data-state={tone}
      {...attributes}
    >
      <StateIcon tone={tone} />
      {expanded ? (
        <div className="pos-step__card">
          <div className="pos-step__head">
            <span className="pos-step__title">{title}</span>
            {lozenge}
          </div>
          {detail === undefined ? null : <p className="pos-step__detail">{detail}</p>}
          {children}
          {actions === undefined ? null : <div className="pos-step__actions">{actions}</div>}
        </div>
      ) : (
        <div className="pos-step__body">
          <div className="pos-step__text">
            <span className="pos-step__title">{title}</span>
            {detail === undefined ? null : <span className="pos-step__detail">{detail}</span>}
          </div>
          {lozenge}
        </div>
      )}
    </li>
  );
}

export type StepGroupProps = {
  /** Stage name, e.g. "Before the decision". */
  readonly title: ReactNode;
  /** Short progress note after the title, e.g. "2 of 5 done". */
  readonly count?: ReactNode;
  readonly headingLevel?: 2 | 3 | 4;
  readonly children: ReactNode;
};

/** A stage: small uppercase heading and an ordered list of `StepRow`s joined by a line. */
export function StepGroup({
  title,
  count,
  headingLevel = 3,
  children,
}: StepGroupProps): React.JSX.Element {
  const Heading = `h${String(headingLevel)}` as 'h2' | 'h3' | 'h4';
  return (
    <section className="pos-stage">
      <div className="pos-stage__head">
        <Heading className="pos-eyebrow">{title}</Heading>
        {count === undefined ? null : <span className="pos-stage__count">{count}</span>}
      </div>
      <ol className="pos-steps">{children}</ol>
    </section>
  );
}
