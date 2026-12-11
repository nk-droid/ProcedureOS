import { useId } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import type { Instant } from '@procedureos/contracts';
import { token } from '@atlaskit/tokens';
import { useUiKitText } from '../../i18n/useUiKitText.js';
import type { UiKitText } from '../../i18n/useUiKitText.js';
import {
  DEFAULT_WARNING_WINDOW_DAYS,
  daysUntil,
  dispositionBadgeSpec,
  selectDispositionTone,
} from '../../selectors/dispositionTone.js';
import { isRegionSettled } from '../../state/regionState.js';
import type { RegionState } from '../../state/regionState.js';
import { resolveStatus } from '../../tokens/statusTones.js';
import type { HoldsRegion, QualificationStatusView } from '../../views/qualification.js';
import { AuthorityBoundaryPanel } from '../AuthorityBoundaryPanel/AuthorityBoundaryPanel.js';
import { DataOriginLabel } from '../DataOriginLabel/DataOriginLabel.js';
import { DescriptionList } from '../internal/DescriptionList.js';
import { InlineMessage } from '../internal/InlineMessage.js';
import { InstantText } from '../internal/InstantText.js';
import { SectionHeading } from '../internal/SectionHeading.js';
import type { HeadingLevel } from '../internal/SectionHeading.js';
import { ToneBadge } from '../internal/ToneBadge.js';

export type QualificationStatusSummaryProps = {
  status: QualificationStatusView | null;
  /** State of the qualification region. */
  state: RegionState;
  /** Active holds for the scope. Without it the success gate cannot pass (S17-DR-032). */
  holds?: HoldsRegion;
  /** State of the external application region; defaults to `state`. */
  externalState?: RegionState;
  warningWindowDays?: number;
  /** Reference time for the warning window; defaults to the current time. */
  now?: Instant;
  headingLevel?: HeadingLevel;
};

const sectionStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: token('space.100'),
};
const dispositionStyle: CSSProperties = {
  display: 'inline-flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: token('space.100'),
};
const validityStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: token('space.050'),
};

function validityText(status: QualificationStatusView, { t, rich }: UiKitText): ReactNode {
  const { validFrom, validUntil } = status;
  if (validFrom !== undefined && validUntil !== undefined) {
    return rich('pos.qualification.validity.fromUntil', {
      from: <InstantText key="from" instant={validFrom} />,
      until: <InstantText key="until" instant={validUntil} />,
    });
  }
  if (validFrom !== undefined) {
    return rich('pos.qualification.validity.from', {
      from: <InstantText key="from" instant={validFrom} />,
    });
  }
  if (validUntil !== undefined) {
    return rich('pos.qualification.validity.until', {
      until: <InstantText key="until" instant={validUntil} />,
    });
  }
  return t('pos.qualification.validity.none');
}

/**
 * Current qualification (design §2.4): disposition, restriction count, validity, active holds,
 * open findings and the authority boundary. The disposition tone comes from
 * `selectDispositionTone`; a region that did not load means no verdict color (S17-AC-009).
 */
export function QualificationStatusSummary({
  status,
  state,
  holds,
  externalState,
  warningWindowDays = DEFAULT_WARNING_WINDOW_DAYS,
  now = new Date().toISOString() as Instant,
  headingLevel,
}: QualificationStatusSummaryProps): React.JSX.Element {
  const text = useUiKitText();
  const { t } = text;
  const headingId = useId();
  const holdsState = holds?.state ?? 'LOADING';
  const activeHolds = holds?.items ?? [];

  let body: ReactNode;
  if (state === 'LOADING') {
    body = (
      <InlineMessage tone="neutral" icon="pending">
        {t('pos.qualification.summary.loading')}
      </InlineMessage>
    );
  } else if (!isRegionSettled(state)) {
    body = (
      <InlineMessage tone="warning" icon="warning" testId="pos-qualification-unavailable">
        {t('pos.qualification.summary.unavailable')}
      </InlineMessage>
    );
  } else if (status === null) {
    body = (
      <InlineMessage tone="neutral" icon="information">
        {t('pos.qualification.summary.none')}
      </InlineMessage>
    );
  } else {
    const tone = selectDispositionTone({
      status,
      regions: { qualification: state, holds: holdsState, external: externalState ?? state },
      activeHolds,
      now,
      warningWindowDays,
    });
    const badge = dispositionBadgeSpec(tone, status.disposition);
    const resolved = resolveStatus('disposition', status.disposition);
    const dispositionLabel = resolved.known
      ? t(resolved.messageKey)
      : t('pos.status.unrecognized', { value: status.disposition });
    const remaining =
      status.validUntil === undefined ? undefined : daysUntil(status.validUntil, now);

    body = (
      <>
        <DescriptionList
          testId="pos-qualification-fields"
          items={[
            {
              key: 'disposition',
              term: t('pos.qualification.summary.disposition'),
              detail: (
                <span style={dispositionStyle}>
                  <ToneBadge
                    tone={badge.tone}
                    icon={badge.icon}
                    label={dispositionLabel}
                    testId="pos-disposition-badge"
                    dataDomain="disposition"
                    dataValue={status.disposition}
                  />
                  <DataOriginLabel
                    origin={status.dataOrigin}
                    {...(status.namespace === undefined ? {} : { namespace: status.namespace })}
                  />
                </span>
              ),
            },
            {
              key: 'restrictions',
              term: t('pos.qualification.summary.restrictions'),
              detail: t('pos.qualification.summary.restrictionCount', {
                count: status.restrictions.length,
              }),
            },
            {
              key: 'validity',
              term: t('pos.qualification.summary.validity'),
              detail: (
                <span style={validityStyle}>
                  <span>{validityText(status, text)}</span>
                  {remaining !== undefined && remaining !== null && remaining <= 0 ? (
                    <InlineMessage tone="danger" icon="error">
                      {t('pos.qualification.validity.ended')}
                    </InlineMessage>
                  ) : null}
                  {remaining !== undefined &&
                  remaining !== null &&
                  remaining > 0 &&
                  remaining <= warningWindowDays ? (
                    <InlineMessage tone="warning" icon="pending">
                      {t('pos.qualification.validity.expiresSoon', { days: remaining })}
                    </InlineMessage>
                  ) : null}
                </span>
              ),
            },
            {
              key: 'holds',
              term: t('pos.qualification.summary.holds'),
              detail: isRegionSettled(holdsState)
                ? t('pos.qualification.summary.holdCount', { count: activeHolds.length })
                : t('pos.qualification.summary.holdsUnavailable'),
            },
            {
              key: 'findings',
              term: t('pos.qualification.summary.findings'),
              detail: t('pos.qualification.summary.findingCount', {
                count: status.openFindings.length,
              }),
            },
          ]}
        />
        {tone === 'neutral-pending' ? (
          <InlineMessage tone="neutral" icon="unknown">
            {t('pos.qualification.summary.gatePending')}
          </InlineMessage>
        ) : null}
        {status.supersededBy === undefined ? null : (
          <InlineMessage tone="warning" icon="archived">
            {t('pos.qualification.summary.superseded')}
          </InlineMessage>
        )}
        <AuthorityBoundaryPanel
          authority={status.authority}
          {...(status.external === undefined ? {} : { external: status.external })}
        />
      </>
    );
  }

  return (
    <section
      aria-labelledby={headingId}
      aria-busy={state === 'LOADING'}
      style={sectionStyle}
      data-testid="pos-qualification-summary"
    >
      <SectionHeading id={headingId} level={headingLevel}>
        {t('pos.qualification.summary.heading')}
      </SectionHeading>
      {body}
    </section>
  );
}
