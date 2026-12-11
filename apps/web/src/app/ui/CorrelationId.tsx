import { useState } from 'react';
import { Msg } from '../i18n/Msg.js';

type CopyState = 'idle' | 'copied' | 'failed';

/**
 * The effective correlation ID, visible and copyable (S17-DR-006, S17-AC-004). The text itself is
 * selectable because clipboard access inside the Custom UI iframe is not guaranteed
 * [VERIFY: SPK-01 Q08]. Placeholder for ui-kit `CorrelationIdChip` (T17-009).
 */
export function CorrelationId({ correlationId }: { correlationId: string }): React.JSX.Element {
  const [copy, setCopy] = useState<CopyState>('idle');
  const onCopy = (): void => {
    const clipboard = (navigator as Partial<Navigator>).clipboard;
    if (clipboard === undefined) {
      setCopy('failed');
      return;
    }
    clipboard.writeText(correlationId).then(
      () => {
        setCopy('copied');
      },
      () => {
        setCopy('failed');
      },
    );
  };
  return (
    <p className="pos-correlation" data-testid="pos-correlation-id">
      <Msg id="pos.state.correlationId" /> <code className="pos-code">{correlationId}</code>{' '}
      <button type="button" className="pos-button pos-button--subtle" onClick={onCopy}>
        <Msg id="pos.state.copyCorrelationId" />
      </button>
      <span role="status" className={copy === 'idle' ? 'pos-visually-hidden' : undefined}>
        {copy === 'copied' ? <Msg id="pos.state.copiedCorrelationId" /> : null}
        {copy === 'failed' ? <Msg id="pos.state.copyFailed" /> : null}
      </span>
    </p>
  );
}
