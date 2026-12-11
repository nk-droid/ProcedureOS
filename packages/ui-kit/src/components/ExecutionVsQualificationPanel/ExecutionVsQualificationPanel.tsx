import { useId } from 'react';
import type { CSSProperties } from 'react';
import type { Instant } from '@procedureos/contracts';
import { token } from '@atlaskit/tokens';
import { useUiKitText } from '../../i18n/useUiKitText.js';
import type { RegionState } from '../../state/regionState.js';
import type {
  ExecutionOutcomeView,
  HoldsRegion,
  QualificationStatusView,
} from '../../views/qualification.js';
import { DataOriginLabel } from '../DataOriginLabel/DataOriginLabel.js';
import { DescriptionList } from '../internal/DescriptionList.js';
import type { DescriptionItem } from '../internal/DescriptionList.js';
import { InlineMessage } from '../internal/InlineMessage.js';
import { InstantText } from '../internal/InstantText.js';
import { SectionHeading } from '../internal/SectionHeading.js';
import type { HeadingLevel } from '../internal/SectionHeading.js';
import { QualificationStatusSummary } from '../QualificationStatusSummary/QualificationStatusSummary.js';
import { StatusBadge } from '../StatusBadge/StatusBadge.js';

export type ExecutionVsQualificationPanelProps = {
  execution: ExecutionOutcomeView;
  qualification: QualificationStatusView | null;
  qualificationState: RegionState;
  holds?: HoldsRegion;
  externalState?: RegionState;
  warningWindowDays?: number;
  now?: Instant;
  headingLevel?: HeadingLevel;
};

const panelStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: token('space.300'),
  alignItems: 'flex-start',
};
const regionStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: token('space.100'),
  flexGrow: 1,
  flexBasis: '20rem',
  padding: token('space.200'),
  borderRadius: token('radius.medium'),
  backgroundColor: token('elevation.surface.sunken'),
};

/**
 * The historical execution outcome and the current qualification in two separately labelled
 * regions (S17-DR-031): a completed run is neutral and never stands in for qualification.
 */
export function ExecutionVsQualificationPanel({
  execution,
  qualification,
  qualificationState,
  holds,
  externalState,
  warningWindowDays,
  now,
  headingLevel,
}: ExecutionVsQualificationPanelProps): React.JSX.Element {
  const { t } = useUiKitText();
  const headingId = useId();
  const items: DescriptionItem[] = [
    {
      key: 'procedure',
      term: t('pos.execution.historical.procedure'),
      detail: t('pos.execution.historical.procedureVersion', {
        name: execution.procedure.name,
        semver: execution.version.semver,
      }),
    },
    {
      key: 'outcome',
      term: t('pos.execution.historical.outcome'),
      detail: <StatusBadge domain="execution" value={execution.state} />,
    },
    {
      key: 'started',
      term: t('pos.execution.historical.started'),
      detail: <InstantText instant={execution.startedAt} />,
    },
  ];
  if (execution.completedAt !== undefined) {
    items.push({
      key: 'ended',
      term: t('pos.execution.historical.ended'),
      detail: <InstantText instant={execution.completedAt} />,
    });
  }
  return (
    <div style={panelStyle} data-testid="pos-execution-vs-qualification">
      <section
        aria-labelledby={headingId}
        style={regionStyle}
        data-testid="pos-historical-execution"
      >
        <SectionHeading id={headingId} level={headingLevel}>
          {t('pos.execution.historical.heading')}
        </SectionHeading>
        <DataOriginLabel
          origin={execution.dataOrigin}
          {...(execution.namespace === undefined ? {} : { namespace: execution.namespace })}
        />
        <DescriptionList items={items} />
        <InlineMessage tone="neutral" icon="history">
          {t('pos.execution.historical.note')}
        </InlineMessage>
      </section>
      <div style={regionStyle}>
        <QualificationStatusSummary
          status={qualification}
          state={qualificationState}
          {...(holds === undefined ? {} : { holds })}
          {...(externalState === undefined ? {} : { externalState })}
          {...(warningWindowDays === undefined ? {} : { warningWindowDays })}
          {...(now === undefined ? {} : { now })}
          {...(headingLevel === undefined ? {} : { headingLevel })}
        />
      </div>
    </div>
  );
}
