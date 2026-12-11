import { useId } from 'react';
import type { CSSProperties } from 'react';
import { token } from '@atlaskit/tokens';
import { useUiKitText } from '../../i18n/useUiKitText.js';
import { bannerStyle } from '../../tokens/toneStyles.js';
import type { SourceCoverageView } from '../../views/trace.js';
import { DescriptionList } from '../internal/DescriptionList.js';
import { InlineMessage } from '../internal/InlineMessage.js';
import { SectionHeading } from '../internal/SectionHeading.js';
import type { HeadingLevel } from '../internal/SectionHeading.js';
import { StatusBadge } from '../StatusBadge/StatusBadge.js';

export type CoverageBannerProps = {
  sources: readonly SourceCoverageView[];
  headingLevel?: HeadingLevel;
};

const contentStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: token('space.100'),
  flexGrow: 1,
};
const listStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: token('space.100'),
  margin: token('space.0'),
  padding: token('space.0'),
  listStyle: 'none',
};
const itemStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: token('space.050'),
};
const sourceStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: token('space.100'),
  margin: token('space.0'),
  fontWeight: token('font.weight.semibold'),
};

/** Only a source searched completely within its declared scope counts as established. */
export const isCoverageComplete = (source: SourceCoverageView): boolean =>
  source.state === 'COMPLETE_WITHIN_DECLARED_SCOPE';

/**
 * Per-source context coverage (CTX-006, S17-DR-027). Complete coverage is stated as complete
 * within each declared scope, never as complete overall; any other state, or no sources at all,
 * reads "Context not fully established" in the warning tone.
 */
export function CoverageBanner({ sources, headingLevel }: CoverageBannerProps): React.JSX.Element {
  const { t, ref } = useUiKitText();
  const headingId = useId();
  const established = sources.length > 0 && sources.every(isCoverageComplete);
  const tone = established ? 'information' : 'warning';

  return (
    <section
      aria-labelledby={headingId}
      style={bannerStyle(tone)}
      data-testid="pos-coverage-banner"
      data-pos-tone={tone}
    >
      <div style={contentStyle}>
        <SectionHeading id={headingId} level={headingLevel}>
          {t('pos.coverage.heading')}
        </SectionHeading>
        {established ? (
          <InlineMessage tone="information" icon="information" testId="pos-coverage-summary">
            {t('pos.coverage.completeWithinScope')}
          </InlineMessage>
        ) : (
          <InlineMessage tone="warning" icon="warning" testId="pos-coverage-summary">
            {t('pos.coverage.notEstablished')}
          </InlineMessage>
        )}
        {sources.length === 0 ? (
          <InlineMessage tone="warning" icon="unknown">
            {t('pos.coverage.noSources')}
          </InlineMessage>
        ) : (
          <ul aria-label={t('pos.coverage.sources')} style={listStyle}>
            {sources.map((source, index) => (
              <li
                key={`${source.sourceLabel}-${String(index)}`}
                style={itemStyle}
                data-testid="pos-coverage-source"
              >
                <p style={sourceStyle}>
                  <span>{source.sourceLabel}</span>
                  <StatusBadge domain="coverage" value={source.state} size="small" />
                </p>
                <DescriptionList
                  items={[
                    {
                      key: 'scope',
                      term: t('pos.coverage.declaredScope'),
                      detail: ref(source.declaredScope),
                    },
                    {
                      key: 'access',
                      term: t('pos.coverage.accessContext'),
                      detail: (
                        <StatusBadge
                          domain="accessContext"
                          value={source.accessContext}
                          size="small"
                        />
                      ),
                    },
                  ]}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
