/**
 * @procedureos/ui-kit — presentational React components for ProcedureOS (S17, design §2.4).
 * Components take display-ready props, never fetch, render text through react-intl and take
 * colors and spacing from Atlaskit design tokens.
 */
export * from './components/CorrelationIdChip/index.js';
export * from './components/DataOriginLabel/index.js';
export * from './components/NamespaceBanner/index.js';
export * from './components/StatusBadge/index.js';
export type { BadgeSize } from './components/internal/ToneBadge.js';
export type { HeadingLevel } from './components/internal/SectionHeading.js';
export { UI_KIT_MESSAGES_EN } from './i18n/messages.en.js';
export type { UiKitMessageKey } from './i18n/messages.en.js';
export { STATUS_MESSAGES_EN } from './i18n/statusMessages.en.js';
export type { MessageRef, MessageValues } from './i18n/useUiKitText.js';
export {
  RESTRICTION_STATUSES,
  STATUS_DOMAINS,
  STATUS_DOMAIN_ENUMS,
  STATUS_TONES,
  TONE_ICONS,
  resolveStatus,
  statusDomainValues,
} from './tokens/statusTones.js';
export type {
  ResolvedStatus,
  RestrictionStatus,
  StatusDomain,
  StatusDomainValues,
  StatusIcon,
  StatusMessageKey,
  StatusToneSpec,
  Tone,
} from './tokens/statusTones.js';
export type { Emphasis } from './tokens/toneStyles.js';
