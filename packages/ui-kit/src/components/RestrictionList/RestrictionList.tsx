import type { CSSProperties } from 'react';
import { token } from '@atlaskit/tokens';
import { useUiKitText } from '../../i18n/useUiKitText.js';
import { isRegionSettled } from '../../state/regionState.js';
import type { RegionState } from '../../state/regionState.js';
import type { RestrictionView } from '../../views/qualification.js';
import { DescriptionList } from '../internal/DescriptionList.js';
import { InlineMessage } from '../internal/InlineMessage.js';
import { InstantText } from '../internal/InstantText.js';
import { StatusBadge } from '../StatusBadge/StatusBadge.js';

export type RestrictionListProps = {
  restrictions: readonly RestrictionView[];
  state: RegionState;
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
  font: token('font.body'),
  fontWeight: token('font.weight.semibold'),
  margin: token('space.0'),
};
const descriptionStyle: CSSProperties = { margin: token('space.0'), font: token('font.body') };

/** Qualification restrictions with owner, end date and status (design §2.4). */
export function RestrictionList({ restrictions, state }: RestrictionListProps): React.JSX.Element {
  const { t, ref } = useUiKitText();

  if (state === 'LOADING') {
    return (
      <div aria-busy="true" data-testid="pos-restriction-list">
        <InlineMessage tone="neutral" icon="pending">
          {t('pos.qualification.restriction.loading')}
        </InlineMessage>
      </div>
    );
  }
  if (!isRegionSettled(state)) {
    return (
      <div data-testid="pos-restriction-list">
        <InlineMessage tone="warning" icon="warning">
          {t('pos.qualification.restriction.unavailable')}
        </InlineMessage>
      </div>
    );
  }
  // "None" only once the region loaded (S17-DR-027).
  if (restrictions.length === 0) {
    return (
      <div data-testid="pos-restriction-list">
        <InlineMessage tone="neutral" icon="information">
          {t('pos.qualification.restriction.none')}
        </InlineMessage>
      </div>
    );
  }
  return (
    <ul
      aria-label={t('pos.qualification.restriction.listLabel')}
      style={listStyle}
      data-testid="pos-restriction-list"
    >
      {restrictions.map((restriction) => (
        <li key={restriction.restrictionId} style={itemStyle}>
          <p style={titleStyle}>
            <span>{ref(restriction.kind)}</span>
            <StatusBadge domain="restriction" value={restriction.status} size="small" />
          </p>
          <p style={descriptionStyle}>{ref(restriction.description)}</p>
          <DescriptionList
            items={[
              {
                key: 'owner',
                term: t('pos.qualification.restriction.owner'),
                detail:
                  restriction.owner.kind === 'ROLE'
                    ? t('pos.qualification.restriction.ownerRole', {
                        name: restriction.owner.displayName,
                      })
                    : restriction.owner.displayName,
              },
              {
                key: 'validUntil',
                term: t('pos.qualification.restriction.validUntil'),
                detail:
                  restriction.validUntil === undefined ? (
                    t('pos.qualification.restriction.noEnd')
                  ) : (
                    <InstantText instant={restriction.validUntil} />
                  ),
              },
            ]}
          />
        </li>
      ))}
    </ul>
  );
}
