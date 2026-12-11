import type { ReactNode } from 'react';
import { Msg } from '../i18n/Msg.js';
import type { MessageValues } from '../i18n/Msg.js';
import type { MessageId } from '../i18n/messages.js';

/*
 * Minimal local state components for the shell. They are placeholders for the ui-kit state
 * components (T17-006, T17-009: `EmptyState`, `ErrorState`, `NotAvailableState`, …) and keep the
 * same accessibility contract: a heading, text, no colour-only meaning, `role="alert"` only for
 * failures the user caused or must act on. Styles come from the static `shell.css`.
 */

export type StateTone = 'neutral' | 'warning' | 'danger';

export function StateMessage({
  titleId,
  bodyId,
  bodyValues,
  tone = 'neutral',
  headingLevel = 2,
  role,
  actions,
  children,
}: {
  titleId: MessageId;
  bodyId?: MessageId;
  bodyValues?: MessageValues;
  tone?: StateTone;
  headingLevel?: 1 | 2;
  role?: 'alert' | 'status';
  actions?: ReactNode;
  children?: ReactNode;
}): React.JSX.Element {
  const Heading = headingLevel === 1 ? 'h1' : 'h2';
  return (
    <section className={`pos-state pos-state--${tone}`} role={role} data-testid="pos-state">
      <Heading className="pos-state__title" tabIndex={headingLevel === 1 ? -1 : undefined}>
        <Msg id={titleId} />
      </Heading>
      {bodyId === undefined ? null : (
        <p className="pos-state__body">
          <Msg id={bodyId} {...(bodyValues === undefined ? {} : { values: bodyValues })} />
        </p>
      )}
      {children}
      {actions === undefined ? null : <div className="pos-state__actions">{actions}</div>}
    </section>
  );
}

/** Busy region with a text alternative; the skeleton itself is decorative. */
export function LoadingState({ labelId }: { labelId: MessageId }): React.JSX.Element {
  return (
    <div className="pos-loading" role="status" aria-busy="true" data-testid="pos-loading">
      <span className="pos-visually-hidden">
        <Msg id={labelId} />
      </span>
      <div className="pos-skeleton" aria-hidden="true" />
      <div className="pos-skeleton pos-skeleton--short" aria-hidden="true" />
    </div>
  );
}

export function ReloadButton(): React.JSX.Element {
  return (
    <button
      type="button"
      className="pos-button pos-button--primary"
      onClick={() => {
        window.location.reload();
      }}
    >
      <Msg id="pos.shell.reload" />
    </button>
  );
}
