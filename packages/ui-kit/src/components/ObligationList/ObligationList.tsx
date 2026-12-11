import type { CSSProperties, ReactNode } from 'react';
import type { ObligationLifecycle } from '@procedureos/contracts';
import { token } from '@atlaskit/tokens';
import type { UiKitMessageKey } from '../../i18n/messages.en.js';
import { useUiKitText } from '../../i18n/useUiKitText.js';
import { isRegionSettled } from '../../state/regionState.js';
import type { RegionState } from '../../state/regionState.js';
import type { ObligationView, PermittedRefView, TraceLinkView } from '../../views/trace.js';
import { DescriptionList } from '../internal/DescriptionList.js';
import type { DescriptionItem } from '../internal/DescriptionList.js';
import { InlineMessage } from '../internal/InlineMessage.js';
import { NavLink } from '../internal/NavLink.js';
import { TechnicalDetails } from '../internal/TechnicalDetails.js';
import { StatusBadge } from '../StatusBadge/StatusBadge.js';

export type ObligationListProps = {
  obligations: readonly ObligationView[];
  state?: RegionState;
  /** Shows the activating finding and rule (S17-DR-034); on by default. */
  showSource?: boolean;
  onNavigate?: (link: TraceLinkView) => void;
};

const LIFECYCLE_KEYS: Readonly<Record<ObligationLifecycle, UiKitMessageKey>> = {
  EXECUTION_GATE: 'pos.trace.obligation.lifecycle.EXECUTION_GATE',
  QUALIFICATION_CONDITION: 'pos.trace.obligation.lifecycle.QUALIFICATION_CONDITION',
};

const listStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: token('space.150'),
  margin: token('space.0'),
  padding: token('space.0'),
  listStyle: 'none',
};
const itemStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: token('space.075'),
  padding: token('space.100'),
  borderRadius: token('radius.small'),
  backgroundColor: token('elevation.surface.sunken'),
};
const titleStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: token('space.100'),
  margin: token('space.0'),
  font: token('font.body'),
  fontWeight: token('font.weight.semibold'),
};
const evidenceStyle: CSSProperties = {
  margin: token('space.0'),
  paddingInlineStart: token('space.250'),
};
const idStyle: CSSProperties = { margin: token('space.0') };

/**
 * Obligations with status and lifecycle (execution gate or qualification condition). A
 * context-activated obligation names the finding and rule that activated it where the viewer
 * may see them, else the role to contact (S17-DR-034, CDR-014).
 */
export function ObligationList({
  obligations,
  state = 'READY',
  showSource = true,
  onNavigate,
}: ObligationListProps): React.JSX.Element {
  const { t, ref } = useUiKitText();

  const lifecycleLabel = (lifecycle: string): string => {
    const table: Readonly<Record<string, UiKitMessageKey>> = LIFECYCLE_KEYS;
    const key = Object.hasOwn(table, lifecycle) ? table[lifecycle] : undefined;
    return key === undefined
      ? t('pos.trace.obligation.lifecycle.unrecognized', { value: lifecycle })
      : t(key);
  };

  const refDetail = (source: PermittedRefView): ReactNode => {
    if (source.restricted) {
      return source.contactRole === undefined
        ? t('pos.trace.restrictedNode')
        : t('pos.trace.restrictedNodeContact', { role: source.contactRole.displayName });
    }
    return source.link === undefined ? (
      source.label
    ) : (
      <NavLink link={source.link} onNavigate={onNavigate} />
    );
  };

  if (state === 'LOADING') {
    return (
      <div aria-busy="true" data-testid="pos-obligation-list">
        <InlineMessage tone="neutral" icon="pending">
          {t('pos.trace.obligation.loading')}
        </InlineMessage>
      </div>
    );
  }
  if (!isRegionSettled(state)) {
    return (
      <div data-testid="pos-obligation-list">
        <InlineMessage tone="warning" icon="warning">
          {t('pos.trace.obligation.unavailable')}
        </InlineMessage>
      </div>
    );
  }
  if (obligations.length === 0) {
    return (
      <div data-testid="pos-obligation-list">
        <InlineMessage tone="neutral" icon="information">
          {t('pos.trace.obligation.none')}
        </InlineMessage>
      </div>
    );
  }

  return (
    <ul
      aria-label={t('pos.trace.obligation.listLabel')}
      style={listStyle}
      data-testid="pos-obligation-list"
    >
      {obligations.map((obligation) => {
        const items: DescriptionItem[] = [
          {
            key: 'lifecycle',
            term: t('pos.trace.obligation.lifecycle'),
            detail: lifecycleLabel(obligation.lifecycle),
          },
        ];
        if (showSource && obligation.activatingFinding !== undefined) {
          items.push({
            key: 'finding',
            term: t('pos.trace.obligation.activatingFinding'),
            detail: refDetail(obligation.activatingFinding),
          });
        }
        if (showSource && obligation.activatingRule !== undefined) {
          items.push({
            key: 'rule',
            term: t('pos.trace.obligation.activatingRule'),
            detail: refDetail(obligation.activatingRule),
          });
        }
        if (obligation.requiredEvidence.length > 0) {
          items.push({
            key: 'evidence',
            term: t('pos.trace.obligation.requiredEvidence'),
            detail: (
              <ul style={evidenceStyle}>
                {obligation.requiredEvidence.map((evidence) => (
                  <li key={evidence.messageKey}>{ref(evidence)}</li>
                ))}
              </ul>
            ),
          });
        }
        return (
          <li key={obligation.obligationId} style={itemStyle} data-testid="pos-obligation">
            <p style={titleStyle}>
              <span>{ref(obligation.label)}</span>
              <StatusBadge domain="obligation" value={obligation.status} size="small" />
            </p>
            <DescriptionList items={items} />
            <TechnicalDetails>
              <p style={idStyle}>{t('pos.trace.obligation.id', { id: obligation.obligationId })}</p>
            </TechnicalDetails>
          </li>
        );
      })}
    </ul>
  );
}
