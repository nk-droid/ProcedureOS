import type { CSSProperties } from 'react';
import { token } from '@atlaskit/tokens';
import type { UiKitMessageKey } from '../../i18n/messages.en.js';
import { useUiKitText } from '../../i18n/useUiKitText.js';
import type { StatusDomain } from '../../tokens/statusTones.js';
import type { FactProvenanceView } from '../../views/trace.js';
import { StatusBadge } from '../StatusBadge/StatusBadge.js';

type ProvenanceField = keyof FactProvenanceView;

const FIELDS: readonly (readonly [ProvenanceField, StatusDomain, UiKitMessageKey])[] = [
  ['queryMethod', 'queryMethod', 'pos.fact.queryMethod'],
  ['verificationStatus', 'verificationStatus', 'pos.fact.verificationStatus'],
  ['provenanceClass', 'provenanceClass', 'pos.fact.provenanceClass'],
  ['accessContext', 'accessContext', 'pos.fact.accessContext'],
];

const listStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  columnGap: token('space.200'),
  rowGap: token('space.050'),
  margin: token('space.0'),
  font: token('font.body.small'),
};
const pairStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: token('space.050'),
};
const termStyle: CSSProperties = { color: token('color.text.subtle') };
const detailStyle: CSSProperties = { margin: token('space.0') };

/**
 * Labelled provenance chips (CTX-005–007): query method ("Teamwork Graph", "Direct source",
 * "Human provided"), verification, provenance class and access context. Renders nothing when
 * no field is set.
 */
export function ProvenanceFields({
  provenance,
}: {
  provenance: FactProvenanceView;
}): React.JSX.Element | null {
  const { t } = useUiKitText();
  const present = FIELDS.flatMap(([field, domain, labelKey]) => {
    const value = provenance[field];
    return value === undefined ? [] : [{ field, domain, labelKey, value }];
  });
  if (present.length === 0) return null;
  return (
    <dl style={listStyle} data-testid="pos-provenance">
      {present.map(({ field, domain, labelKey, value }) => (
        <div key={field} style={pairStyle}>
          <dt style={termStyle}>{t(labelKey)}</dt>
          <dd style={detailStyle}>
            <StatusBadge domain={domain} value={value} size="small" />
          </dd>
        </div>
      ))}
    </dl>
  );
}
