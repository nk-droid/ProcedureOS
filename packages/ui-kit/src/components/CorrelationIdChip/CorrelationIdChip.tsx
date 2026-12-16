import { useState } from 'react';
import type { CSSProperties } from 'react';
import CopyIcon from '@atlaskit/icon/core/copy';
import { cjsDefault } from '../../tokens/cjsDefault.js';
import { token } from '@atlaskit/tokens';
import { useUiKitText } from '../../i18n/useUiKitText.js';
import type { UiKitMessageKey } from '../../i18n/messages.en.js';
import { IconButton } from '../internal/IconButton.js';

export type CorrelationIdChipProps = {
  correlationId: string;
  /**
   * Clipboard writer; defaults to `navigator.clipboard`. Custom UI iframes may block the
   * clipboard, in which case the chip says so and the visible ID stays selectable. Clipboard
   * access inside the Custom UI iframe is not guaranteed [VERIFY: SPK-01 Q08].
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
      <IconButton
        label={t('pos.shell.correlationId.copy')}
        icon={cjsDefault(CopyIcon)}
        onClick={onCopy}
      />
      <span role="status">{statusKey === null ? '' : t(statusKey)}</span>
    </span>
  );
}
