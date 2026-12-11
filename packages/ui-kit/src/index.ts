/**
 * @procedureos/ui-kit — presentational React components for ProcedureOS (S17, design §2.4).
 * Components take display-ready props, never fetch, render text through react-intl and take
 * colors and spacing from Atlaskit design tokens.
 */
export * from './components/AuthorityBoundaryPanel/index.js';
export * from './components/CorrelationIdChip/index.js';
export * from './components/CoverageBanner/index.js';
export * from './components/DataOriginLabel/index.js';
export * from './components/DecisionTrace/index.js';
export * from './components/EmptyState/index.js';
export * from './components/ErrorState/index.js';
export * from './components/ExecutionVsQualificationPanel/index.js';
export * from './components/FindingStateGrid/index.js';
export * from './components/FreshnessIndicator/index.js';
export * from './components/HoldBanner/index.js';
export * from './components/JiraStatusNote/index.js';
export * from './components/LoadingState/index.js';
export * from './components/NamespaceBanner/index.js';
export * from './components/NotAvailableState/index.js';
export * from './components/ObligationList/index.js';
export * from './components/PartialDataBanner/index.js';
export * from './components/PermissionDeniedState/index.js';
export * from './components/QualificationStatusSummary/index.js';
export * from './components/RestrictionList/index.js';
export * from './components/ScopeHeader/index.js';
export * from './components/StaleState/index.js';
export * from './components/StatusBadge/index.js';
export type { BadgeSize } from './components/internal/ToneBadge.js';
export type { HeadingLevel } from './components/internal/SectionHeading.js';
export type { StateHeadingLevel, StateTone } from './components/internal/StatePanel.js';
export { formatDuration, formatRelative, relativeParts } from './i18n/formatDuration.js';
export type { RelativeParts, RelativeUnit } from './i18n/formatDuration.js';
export { formatInstant } from './i18n/formatInstant.js';
export type { InstantVariant } from './i18n/formatInstant.js';
export { UI_KIT_MESSAGES_EN } from './i18n/messages.en.js';
export type { UiKitMessageKey } from './i18n/messages.en.js';
export { STATUS_MESSAGES_EN } from './i18n/statusMessages.en.js';
export { formatMessageRef, formatStatusLabel, formatUiKitMessage } from './i18n/useUiKitText.js';
export type { MessageRef, MessageValues } from './i18n/useUiKitText.js';
export { selectAuthorityVariant } from './selectors/authorityVariant.js';
export {
  DEFAULT_WARNING_WINDOW_DAYS,
  daysUntil,
  selectDispositionTone,
} from './selectors/dispositionTone.js';
export type {
  DispositionGateRegions,
  DispositionTone,
  DispositionToneInput,
} from './selectors/dispositionTone.js';
export { formatPresentedMessage, listEmpty, renderFact } from './selectors/renderFact.js';
export type {
  FactPresentation,
  ListEmptyPresentation,
  PresentedMessage,
} from './selectors/renderFact.js';
export { isRegionSettled } from './state/regionState.js';
export type { RegionState } from './state/regionState.js';
export {
  SUCCESS_TONE_SELECTOR,
  assertNoSuccessToneWhen,
  findSuccessToneElements,
} from './testing/successTone.js';
export {
  AUTHORITY_TONES,
  RESTRICTION_STATUSES,
  STATUS_DOMAINS,
  STATUS_DOMAIN_ENUMS,
  STATUS_TONES,
  TONE_ICONS,
  resolveStatus,
  statusDomainValues,
} from './tokens/statusTones.js';
export type {
  AuthorityVariant,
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
export type * from './views/qualification.js';
export type * from './views/trace.js';
