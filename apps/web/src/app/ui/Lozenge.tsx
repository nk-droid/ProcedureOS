import type { ReactNode } from 'react';
import { Msg } from '../i18n/Msg.js';
import type { MessageId } from '../i18n/messages.js';

/**
 * The six states the UI colours (design rule 4: colour is state, never decoration).
 * - `done` (success): met, accepted, published
 * - `waiting` (information): someone else is next
 * - `turn` (warning): your turn, or something needs attention
 * - `refused` (danger): blocked by a rule
 * - `restricted` (discovery): qualified with limits
 * - `neutral`: later, not started
 */
export type StateTone = 'done' | 'waiting' | 'turn' | 'refused' | 'restricted' | 'neutral';

/** The default word for each state; pass `children` for a more specific one. */
export const STATE_TONE_LABELS: Readonly<Record<StateTone, MessageId>> = {
  done: 'pos.ui.state.done',
  waiting: 'pos.ui.state.waiting',
  turn: 'pos.ui.state.turn',
  refused: 'pos.ui.state.refused',
  restricted: 'pos.ui.state.restricted',
  neutral: 'pos.ui.state.neutral',
};

export type LozengeProps = {
  readonly tone: StateTone;
  /** Label; defaults to the tone's word ("Done", "Waiting", "Your turn", …). */
  readonly children?: ReactNode;
  /** Solid fill, for the one item that needs the viewer now. */
  readonly bold?: boolean;
};

/** A short uppercase status label in its state's colour (`.pos-lozenge--<tone>`). */
export function Lozenge({ tone, children, bold = false }: LozengeProps): React.JSX.Element {
  return (
    <span
      className={`pos-lozenge pos-lozenge--${tone}${bold ? ' pos-lozenge--bold' : ''}`}
      data-tone={tone}
    >
      {children ?? <Msg id={STATE_TONE_LABELS[tone]} />}
    </span>
  );
}
