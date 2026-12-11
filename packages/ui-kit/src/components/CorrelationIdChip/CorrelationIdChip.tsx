import { useState } from 'react';
import type { CSSProperties } from 'react';
import CopyIcon from '@atlaskit/icon/core/copy';
import { token } from '@atlaskit/tokens';
import { useUiKitText } from '../../i18n/useUiKitText.js';
import type { UiKitMessageKey } from '../../i18n/messages.en.js';

export type CorrelationIdChipProps = {
  correlationId: string;
  /**
   * Clipboard writer; defaults to `navigator.clipboard`. Custom UI iframes may block the
   * clipboard, in which case the chip says so and the visible ID stays selectable.
   */
  copyText?: (text: string) => Promise<void>;
};

type CopyState = 'idle' | 'copied' | 'failed';

const COPY_STATE_KEYS: Readonly<Record<CopyState, UiKitMessageKey | null>> = {
  idle: null,
  copied: 'pos.shell.correlationId.copied',
  failed: 'pos.shell.correlationId.copyFailed',
};

async function writeToClipboard(text: string): Promise<void> {
  await navigator.clipboard.writeText(text);
}

const chipStyle: CSSProperties = {
  display: 'inline-flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: token('space.050'),
  font: token('font.body.small'),
  color: token('color.text.subtle'),
};
const codeStyle: CSSProperties = {
  font: token('font.code'),
  color: token('color.text'),
  backgroundColor: token('color.background.neutral'),
  borderRadius: token('radius.small'),
  paddingInline: token('space.050'),
};
// Minimum 24×24 target (S17-DR-059).
const buttonStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  minWidth: token('space.300'),
  minHeight: token('space.300'),
  padding: token('space.0'),
  borderWidth: token('border.width'),
  borderStyle: 'solid',
  borderColor: token('color.border'),
  borderRadius: token('radius.small'),
  backgroundColor: token('color.background.neutral.subtle'),
  color: token('color.icon'),
  cursor: 'pointer',
};

/** Correlation ID with a labelled copy button; a polite live region confirms the copy. */
export function CorrelationIdChip({
  correlationId,
  copyText = writeToClipboard,
}: CorrelationIdChipProps): React.JSX.Element {
  const { t } = useUiKitText();
  const [copyState, setCopyState] = useState<CopyState>('idle');
  const statusKey = COPY_STATE_KEYS[copyState];

  const onCopy = (): void => {
    setCopyState('idle');
    copyText(correlationId).then(
      () => {
        setCopyState('copied');
      },
      () => {
        setCopyState('failed');
      },
    );
  };

  return (
    <span style={chipStyle} data-testid="pos-correlation-id">
      <span>{t('pos.shell.correlationId.label')}</span>
      <code style={codeStyle}>{correlationId}</code>
      <button
        type="button"
        style={buttonStyle}
        aria-label={t('pos.shell.correlationId.copy')}
        onClick={onCopy}
      >
        <CopyIcon label="" size="small" />
      </button>
      <span role="status">{statusKey === null ? '' : t(statusKey)}</span>
    </span>
  );
}
