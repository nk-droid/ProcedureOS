import type { CSSProperties } from 'react';
import type { Instant } from '@procedureos/contracts';
import { token } from '@atlaskit/tokens';
import VisuallyHidden from '@atlaskit/visually-hidden';
import { formatDuration, formatRelative } from '../../i18n/formatDuration.js';
import { formatInstant } from '../../i18n/formatInstant.js';
import type { UiKitMessageKey } from '../../i18n/messages.en.js';
import { useUiKitText } from '../../i18n/useUiKitText.js';
import { STATUS_ICONS } from '../../tokens/statusIcons.js';
import type { StatusIcon, Tone } from '../../tokens/statusTones.js';
import { TONE_COLORS } from '../../tokens/toneStyles.js';
import type { FreshnessState, FreshnessView } from '../../views/trace.js';

export type FreshnessIndicatorProps = FreshnessView & {
  /** Reference time for the relative text; defaults to the render time. */
  now?: Instant;
};

type FreshnessSpec = {
  readonly tone: Tone;
  readonly icon: StatusIcon;
  readonly labelKey: UiKitMessageKey | null;
};

// Fresh is neutral, not success: a recent check says nothing about the outcome.
const FRESHNESS_SPECS: Readonly<Record<FreshnessState, FreshnessSpec>> = {
  FRESH: { tone: 'neutral', icon: 'history', labelKey: null },
  STALE: { tone: 'warning', icon: 'warning', labelKey: 'pos.time.freshness.stale' },
  UNKNOWN: { tone: 'warning', icon: 'unknown', labelKey: 'pos.time.freshness.unknown' },
};

const lineStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: token('space.075'),
  margin: token('space.0'),
  font: token('font.body.small'),
  color: token('color.text.subtle'),
};
const labelStyle: CSSProperties = {
  fontWeight: token('font.weight.semibold'),
  color: token('color.text'),
};

/**
 * When context was last checked, against the server's tolerance (CTX-007, design §2.4). The
 * state comes from the server; the UI never decides freshness. Stale and unknown add a warning
 * glyph and a word, so the state never depends on color.
 */
export function FreshnessIndicator({
  checkedAt,
  state,
  toleranceSeconds,
  now,
}: FreshnessIndicatorProps): React.JSX.Element {
  const { intl, t, rich } = useUiKitText();
  const known = Object.hasOwn(FRESHNESS_SPECS, state);
  const spec = known ? FRESHNESS_SPECS[state] : FRESHNESS_SPECS.UNKNOWN;
  const Icon = STATUS_ICONS[spec.icon];
  const absolute = formatInstant(intl, checkedAt, 'datetime');
  const relative =
    formatRelative(intl, checkedAt, now ?? (new Date().toISOString() as Instant)) ?? absolute;
  const limit = toleranceSeconds === undefined ? null : formatDuration(intl, toleranceSeconds);
  const time = (
    <time key="relative" dateTime={checkedAt} title={absolute}>
      {relative}
    </time>
  );

  return (
    <p
      style={lineStyle}
      data-testid="pos-freshness"
      data-pos-freshness={known ? state : 'UNKNOWN'}
      data-pos-tone={spec.tone}
    >
      <span style={{ display: 'inline-flex', color: TONE_COLORS.subtle[spec.tone].icon }}>
        <Icon label="" size="small" />
      </span>
      {spec.labelKey === null ? null : <span style={labelStyle}>{t(spec.labelKey)}</span>}
      <span>
        {limit === null
          ? rich('pos.time.freshness.checked', { relative: time })
          : rich('pos.time.freshness.checkedWithLimit', { relative: time, limit })}
        <VisuallyHidden> {t('pos.time.absolute', { time: absolute })}</VisuallyHidden>
      </span>
    </p>
  );
}
