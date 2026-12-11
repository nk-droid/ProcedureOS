import { useId } from 'react';
import type { CSSProperties } from 'react';
import { token } from '@atlaskit/tokens';
import { useUiKitText } from '../../i18n/useUiKitText.js';
import type { QualityFindingView } from '../../views/qualification.js';
import { DescriptionList } from '../internal/DescriptionList.js';
import { SectionHeading } from '../internal/SectionHeading.js';
import type { HeadingLevel } from '../internal/SectionHeading.js';
import { TechnicalDetails } from '../internal/TechnicalDetails.js';
import { JiraStatusNote } from '../JiraStatusNote/JiraStatusNote.js';
import { StatusBadge } from '../StatusBadge/StatusBadge.js';

export type FindingStateGridProps = {
  finding: QualityFindingView;
  headingLevel?: HeadingLevel;
};

const sectionStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: token('space.100'),
};
const stackStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-start',
  gap: token('space.050'),
};
const textStyle: CSSProperties = { margin: token('space.0') };

/**
 * A quality finding's four separate states — disposition, containment, corrective action and
 * effectiveness — plus applicability with its reason (QLF-004/005). There is deliberately no
 * summary status: a closed disposition with effectiveness pending never reads as "Closed".
 */
export function FindingStateGrid({
  finding,
  headingLevel = 3,
}: FindingStateGridProps): React.JSX.Element {
  const { t, ref } = useUiKitText();
  const headingId = useId();
  const heading =
    finding.displayKey !== undefined && finding.title !== undefined
      ? t('pos.qualification.finding.heading', { key: finding.displayKey, title: finding.title })
      : (finding.displayKey ?? finding.title ?? t('pos.qualification.finding.headingFallback'));
  const issue = finding.correctiveActionIssue;

  return (
    <section aria-labelledby={headingId} style={sectionStyle} data-testid="pos-finding-state-grid">
      <SectionHeading id={headingId} level={headingLevel}>
        {heading}
      </SectionHeading>
      <DescriptionList
        testId="pos-finding-states"
        items={[
          {
            key: 'disposition',
            term: t('pos.qualification.finding.disposition'),
            detail: (
              <StatusBadge domain="findingDisposition" value={finding.disposition} size="small" />
            ),
          },
          {
            key: 'containment',
            term: t('pos.qualification.finding.containment'),
            detail: (
              <StatusBadge domain="findingContainment" value={finding.containment} size="small" />
            ),
          },
          {
            key: 'correctiveAction',
            term: t('pos.qualification.finding.correctiveAction'),
            detail: (
              <div style={stackStyle}>
                <StatusBadge
                  domain="findingCorrectiveAction"
                  value={finding.correctiveAction}
                  size="small"
                />
                {issue === undefined ? null : <JiraStatusNote {...issue} />}
              </div>
            ),
          },
          {
            key: 'effectiveness',
            term: t('pos.qualification.finding.effectiveness'),
            detail: (
              <StatusBadge
                domain="findingEffectiveness"
                value={finding.effectiveness}
                size="small"
              />
            ),
          },
          {
            key: 'applicability',
            term: t('pos.qualification.finding.applicability'),
            detail: (
              <div style={stackStyle}>
                <StatusBadge
                  domain="findingApplicability"
                  value={finding.applicability}
                  size="small"
                />
                {finding.applicabilityReason === undefined ? null : (
                  <span>{ref(finding.applicabilityReason)}</span>
                )}
              </div>
            ),
          },
        ]}
      />
      <TechnicalDetails>
        <p style={textStyle}>{t('pos.qualification.finding.id', { id: finding.findingId })}</p>
      </TechnicalDetails>
    </section>
  );
}
