import { useUiKitText } from '../../i18n/useUiKitText.js';
import { CorrelationIdChip } from '../CorrelationIdChip/CorrelationIdChip.js';
import { StatePanel, StateText } from '../internal/StatePanel.js';
import type { StateHeadingLevel } from '../internal/StatePanel.js';

export type PartialDataBannerProps = {
  /** Display names of the sections that did not load. */
  missing: readonly string[];
  correlationId?: string;
  headingLevel?: StateHeadingLevel;
};

/**
 * Some regions failed while the rest rendered (S17-DR-024). Names each missing section and infers
 * nothing about it. Renders nothing when no section is missing.
 */
export function PartialDataBanner({
  missing,
  correlationId,
  headingLevel,
}: PartialDataBannerProps): React.JSX.Element | null {
  const { t, intl } = useUiKitText();
  if (missing.length === 0) return null;
  return (
    <StatePanel
      tone="warning"
      icon="warning"
      title={t('pos.state.partial.title')}
      headingLevel={headingLevel}
      testId="pos-partial-data"
      state="PARTIAL"
    >
      <StateText>
        {t('pos.state.partial.missing', {
          sections: intl.formatList(missing, { type: 'conjunction' }),
        })}
      </StateText>
      <StateText>{t('pos.state.partial.noInference')}</StateText>
      {correlationId === undefined ? null : <CorrelationIdChip correlationId={correlationId} />}
    </StatePanel>
  );
}
