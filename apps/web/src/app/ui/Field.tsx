import { useId } from 'react';
import type { ReactNode } from 'react';
import { Msg } from '../i18n/Msg.js';
import type { MessageId } from '../i18n/messages.js';

type FieldControlProps = { readonly id: string; readonly 'aria-describedby'?: string };

/** A labelled control with an optional hint; the hint is announced with the control. */
export function Field({
  label,
  hint,
  children,
}: {
  label: MessageId;
  hint?: MessageId;
  children: (props: FieldControlProps) => ReactNode;
}): React.JSX.Element {
  const id = useId();
  const hintId = `${id}-hint`;
  return (
    <div className="pos-field">
      <label className="pos-field__label" htmlFor={id}>
        <Msg id={label} />
      </label>
      {children({ id, ...(hint === undefined ? {} : { 'aria-describedby': hintId }) })}
      {hint === undefined ? null : (
        <p id={hintId} className="pos-field__hint">
          <Msg id={hint} />
        </p>
      )}
    </div>
  );
}
