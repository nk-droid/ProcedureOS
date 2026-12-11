import { useId } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import type { DecisionAuthorityMode } from '@procedureos/contracts';
import { token } from '@atlaskit/tokens';
import { useUiKitText } from '../../i18n/useUiKitText.js';
import type { UiKitText } from '../../i18n/useUiKitText.js';
import { selectAuthorityVariant } from '../../selectors/authorityVariant.js';
import { AUTHORITY_TONES } from '../../tokens/statusTones.js';
import type { AuthorityVariant } from '../../tokens/statusTones.js';
import { TONE_BORDERS } from '../../tokens/toneStyles.js';
import type { ExternalApplicationView } from '../../views/qualification.js';
import { InlineMessage } from '../internal/InlineMessage.js';
import { InstantText } from '../internal/InstantText.js';
import { TechnicalDetails } from '../internal/TechnicalDetails.js';

export type AuthorityBoundaryPanelProps = {
  authority: DecisionAuthorityMode;
  external?: ExternalApplicationView;
};

const labelStyle: CSSProperties = {
  font: token('font.body.small'),
  fontWeight: token('font.weight.semibold'),
  color: token('color.text.subtle'),
};

function authorityCopy(
  variant: AuthorityVariant,
  external: ExternalApplicationView | undefined,
  { t, rich, ref }: UiKitText,
): ReactNode {
  const system = external?.targetSystemLabel ?? '';
  switch (variant) {
    case 'INTERNAL_ONLY':
      return t('pos.authority.internalOnly');
    case 'EXTERNAL_PENDING':
      return t('pos.authority.pending', { system });
    case 'EXTERNAL_CONFIRMED':
      return external?.lastConfirmedAt === undefined
        ? t('pos.authority.confirmed', { system })
        : rich('pos.authority.confirmedAt', {
            system,
            time: <InstantText key="time" instant={external.lastConfirmedAt} />,
          });
    case 'EXTERNAL_FAILED':
      return external?.failureReason === undefined
        ? t('pos.authority.failed')
        : t('pos.authority.failedWithReason', { reason: ref(external.failureReason) });
    case 'EXTERNAL_UNKNOWN':
      return external?.lastAttemptAt === undefined
        ? t('pos.authority.unknown')
        : rich('pos.authority.unknownSince', {
            time: <InstantText key="time" instant={external.lastAttemptAt} />,
          });
    case 'NOT_APPLICABLE':
      return t('pos.authority.notApplicable');
  }
}

/**
 * Who holds decision authority and whether an external system applied the decision: exactly one
 * of six variants (S17-DR-045, BND-001–004). Status is text with a glyph, not color alone.
 */
export function AuthorityBoundaryPanel({
  authority,
  external,
}: AuthorityBoundaryPanelProps): React.JSX.Element {
  const text = useUiKitText();
  const labelId = useId();
  const variant = selectAuthorityVariant(authority, external);
  const { tone, icon } = AUTHORITY_TONES[variant];
  const showExternalDetails = authority !== 'INTERNAL_RECORD' && external !== undefined;
  const panelStyle: CSSProperties = {
    display: 'flex',
    flexDirection: 'column',
    gap: token('space.050'),
    paddingInlineStart: token('space.150'),
    borderInlineStart: `${token('border.width.selected')} solid ${TONE_BORDERS[tone]}`,
  };
  return (
    <div
      role="group"
      aria-labelledby={labelId}
      style={panelStyle}
      data-testid="pos-authority-boundary"
      data-pos-authority={variant}
    >
      <span id={labelId} style={labelStyle}>
        {text.t('pos.authority.label')}
      </span>
      <InlineMessage tone={tone} icon={icon}>
        {authorityCopy(variant, external, text)}
      </InlineMessage>
      {showExternalDetails && external.isReferenceAdapter ? (
        <InlineMessage tone="discovery" icon="sandbox" testId="pos-reference-adapter">
          {text.t('pos.authority.referenceAdapter')}
        </InlineMessage>
      ) : null}
      {showExternalDetails && external.failureCode !== undefined ? (
        <TechnicalDetails>
          <p>{text.t('pos.authority.failureCode', { code: external.failureCode })}</p>
        </TechnicalDetails>
      ) : null}
    </div>
  );
}
