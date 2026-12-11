import { useId } from 'react';
import type { CSSProperties } from 'react';
import { token } from '@atlaskit/tokens';
import { useUiKitText } from '../../i18n/useUiKitText.js';
import { STATUS_ICONS } from '../../tokens/statusIcons.js';
import { TONE_COLORS, bannerStyle } from '../../tokens/toneStyles.js';
import { SectionHeading } from '../internal/SectionHeading.js';
import type { HeadingLevel } from '../internal/SectionHeading.js';

export type DemoNamespace = { readonly namespace: string; readonly label: string };

export type NamespaceBannerProps = {
  namespaces: readonly DemoNamespace[];
  headingLevel?: HeadingLevel;
};

const iconStyle: CSSProperties = {
  display: 'inline-flex',
  color: TONE_COLORS.subtle.information.icon,
};
const bodyStyle: CSSProperties = { margin: token('space.0') };
const listStyle: CSSProperties = {
  margin: token('space.0'),
  paddingInlineStart: token('space.250'),
};
const contentStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: token('space.050'),
};

/** Page-level notice that demo namespaces are present (S17-DR-028, DEM-010). */
export function NamespaceBanner({
  namespaces,
  headingLevel,
}: NamespaceBannerProps): React.JSX.Element | null {
  const { t } = useUiKitText();
  const headingId = useId();
  if (namespaces.length === 0) return null;
  const Icon = STATUS_ICONS.information;
  return (
    <section
      aria-labelledby={headingId}
      style={bannerStyle('information')}
      data-testid="pos-namespace-banner"
    >
      <span style={iconStyle}>
        <Icon label="" />
      </span>
      <div style={contentStyle}>
        <SectionHeading id={headingId} level={headingLevel}>
          {t('pos.shell.namespaceBanner.title')}
        </SectionHeading>
        <p style={bodyStyle}>{t('pos.shell.namespaceBanner.body')}</p>
        <ul style={listStyle}>
          {namespaces.map((entry) => (
            <li key={entry.namespace}>
              {t('pos.shell.namespaceBanner.item', {
                label: entry.label,
                namespace: entry.namespace,
              })}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
