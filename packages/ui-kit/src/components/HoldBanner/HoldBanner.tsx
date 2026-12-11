import { useId } from 'react';
import type { CSSProperties } from 'react';
import type { ControlledActionKind } from '@procedureos/contracts';
import { token } from '@atlaskit/tokens';
import { useUiKitText } from '../../i18n/useUiKitText.js';
import type { UiKitMessageKey } from '../../i18n/messages.en.js';
import { STATUS_ICONS } from '../../tokens/statusIcons.js';
import { TONE_COLORS, bannerStyle } from '../../tokens/toneStyles.js';
import type { OperationalHoldView } from '../../views/qualification.js';
import { InstantText } from '../internal/InstantText.js';
import { SectionHeading } from '../internal/SectionHeading.js';
import type { HeadingLevel } from '../internal/SectionHeading.js';
import { StatusBadge } from '../StatusBadge/StatusBadge.js';

export type HoldBannerProps = {
  holds: readonly OperationalHoldView[];
  /** Opens the change review that placed a hold; the link shows only when provided. */
  onOpenChangeReview?: (changeReviewId: string) => void;
  headingLevel?: HeadingLevel;
};

const ACTION_KIND_KEYS: Readonly<Record<ControlledActionKind, UiKitMessageKey>> = {
  STEP_COMPLETION: 'pos.change.hold.actionKind.STEP_COMPLETION',
  APPROVAL_DECISION: 'pos.change.hold.actionKind.APPROVAL_DECISION',
  QUALIFICATION_DECISION: 'pos.change.hold.actionKind.QUALIFICATION_DECISION',
  EXTERNAL_APPLICATION: 'pos.change.hold.actionKind.EXTERNAL_APPLICATION',
  EXECUTION_START: 'pos.change.hold.actionKind.EXECUTION_START',
  ALL_CONTROLLED: 'pos.change.hold.actionKind.ALL_CONTROLLED',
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
  gap: token('space.150'),
  margin: token('space.0'),
  padding: token('space.0'),
  listStyle: 'none',
};
const holdStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: token('space.050'),
};
const textStyle: CSSProperties = { margin: token('space.0') };
const reasonStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: token('space.100'),
  margin: token('space.0'),
  fontWeight: token('font.weight.semibold'),
};
const conditionsStyle: CSSProperties = {
  margin: token('space.0'),
  paddingInlineStart: token('space.250'),
};
const linkButtonStyle: CSSProperties = {
  alignSelf: 'flex-start',
  minHeight: token('space.300'),
  padding: token('space.0'),
  borderStyle: 'none',
  backgroundColor: token('color.background.neutral.subtle'),
  color: token('color.link'),
  font: token('font.body'),
  textDecoration: 'underline',
  cursor: 'pointer',
};

/**
 * Active operational holds (CHG-009, design §2.4). Not dismissible: a hold stays visible until
 * the server releases it. Each hold names its reason, the blocked actions, when it took effect
 * and what releases it.
 */
export function HoldBanner({
  holds,
  onOpenChangeReview,
  headingLevel,
}: HoldBannerProps): React.JSX.Element | null {
  const { t, rich, ref, intl } = useUiKitText();
  const headingId = useId();
  if (holds.length === 0) return null;
  const Icon = STATUS_ICONS.blocked;

  const actionLabel = (kind: string): string => {
    const table: Readonly<Record<string, UiKitMessageKey>> = ACTION_KIND_KEYS;
    const key = Object.hasOwn(table, kind) ? table[kind] : undefined;
    return key === undefined
      ? t('pos.change.hold.actionKind.unrecognized', { value: kind })
      : t(key);
  };

  return (
    <section
      aria-labelledby={headingId}
      style={bannerStyle('danger')}
      data-testid="pos-hold-banner"
    >
      <span style={{ display: 'inline-flex', color: TONE_COLORS.subtle.danger.icon }}>
        <Icon label="" />
      </span>
      <div style={contentStyle}>
        <SectionHeading id={headingId} level={headingLevel}>
          {t('pos.change.hold.heading')}
        </SectionHeading>
        <ul style={listStyle}>
          {holds.map((hold) => {
            const changeReviewId = hold.origin.changeReviewId;
            return (
              <li key={hold.holdId} style={holdStyle} data-testid="pos-hold">
                <p style={reasonStyle}>
                  <span>{ref(hold.reason)}</span>
                  <StatusBadge domain="hold" value={hold.status} size="small" />
                </p>
                <p style={textStyle}>
                  {t('pos.change.hold.blocks', {
                    actions: intl.formatList(hold.actionKinds.map(actionLabel), {
                      type: 'conjunction',
                    }),
                  })}
                </p>
                <p style={textStyle}>
                  {rich('pos.change.hold.since', {
                    time: <InstantText key="time" instant={hold.effectiveFrom} />,
                  })}
                </p>
                {hold.releaseConditions.length > 0 ? (
                  <>
                    <p style={textStyle}>{t('pos.change.hold.releaseConditions')}</p>
                    <ul style={conditionsStyle}>
                      {hold.releaseConditions.map((condition) => (
                        <li key={condition.messageKey}>{ref(condition)}</li>
                      ))}
                    </ul>
                  </>
                ) : null}
                {changeReviewId !== undefined && onOpenChangeReview !== undefined ? (
                  <button
                    type="button"
                    style={linkButtonStyle}
                    onClick={() => {
                      onOpenChangeReview(changeReviewId);
                    }}
                  >
                    {t('pos.change.hold.openChangeReview')}
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
