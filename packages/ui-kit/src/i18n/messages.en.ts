import { STATUS_MESSAGES_EN } from './statusMessages.en.js';
import type { StatusMessageKey } from '../tokens/statusTones.js';

/**
 * English defaults for ui-kit copy (S17-DR-062: `pos.<area>.<key>`). ui-kit renders through
 * react-intl and never hard-codes text; the app merges `UI_KIT_MESSAGES_EN` into its catalog
 * (`apps/web/src/i18n/messages/en.json`) so ui-kit keys compile with the rest.
 */
const COMPONENT_MESSAGES_EN = {
  'pos.status.unrecognized': 'Unrecognized status ({value})',

  'pos.shell.dataOrigin.namespace': '(namespace {namespace})',
  'pos.shell.namespaceBanner.title': 'Demo data on this page',
  'pos.shell.namespaceBanner.body':
    'Some records here come from the demo namespaces below. They are not operational records.',
  'pos.shell.namespaceBanner.item': '{label} ({namespace})',

  'pos.shell.correlationId.label': 'Correlation ID',
  'pos.shell.correlationId.copy': 'Copy correlation ID',
  'pos.shell.correlationId.copied': 'Correlation ID copied',
  'pos.shell.correlationId.copyFailed': 'Copy failed. Select the ID and copy it manually.',

  'pos.state.technicalDetails': 'Technical details',

  'pos.qualification.scope.heading': 'Scope',
  'pos.qualification.scope.supplier': 'Supplier',
  'pos.qualification.scope.supplierSite': 'Supplier site',
  'pos.qualification.scope.receivingPlant': 'Receiving plant',
  'pos.qualification.scope.subjectKind': 'Subject type',
  'pos.qualification.scope.subject': 'Subject',
  'pos.qualification.scope.subjectRevision': 'Revision',
  'pos.qualification.scope.unresolved': 'Unresolved',
  'pos.qualification.scope.version': 'Scope version',
  'pos.qualification.scope.copyVersion': 'Copy scope version ID',
  'pos.qualification.scope.loading': 'Loading scope…',
  'pos.qualification.scope.unavailable':
    'The scope is not available right now, or you do not have access to it.',
  'pos.qualification.scope.none': 'Scope not established.',
  'pos.qualification.subjectKind.COMPONENT_REVISION': 'Component revision',
  'pos.qualification.subjectKind.COMPONENT_FAMILY': 'Component family',
  'pos.qualification.subjectKind.MANUFACTURING_PROCESS': 'Manufacturing process',

  'pos.qualification.summary.heading': 'Current qualification',
  'pos.qualification.summary.loading': 'Loading current qualification…',
  'pos.qualification.summary.unavailable':
    'Current qualification status unavailable — do not rely on execution completion as qualification',
  'pos.qualification.summary.none': 'No qualification record exists for this scope.',
  'pos.qualification.summary.disposition': 'Disposition',
  'pos.qualification.summary.restrictions': 'Restrictions',
  'pos.qualification.summary.restrictionCount':
    '{count, plural, =0 {No restrictions} one {# restriction} other {# restrictions}}',
  'pos.qualification.summary.validity': 'Validity',
  'pos.qualification.summary.holds': 'Active holds',
  'pos.qualification.summary.holdCount':
    '{count, plural, =0 {No active holds} one {# active hold} other {# active holds}}',
  'pos.qualification.summary.holdsUnavailable': 'Hold status unavailable',
  'pos.qualification.summary.findings': 'Open findings',
  'pos.qualification.summary.findingCount':
    '{count, plural, =0 {No open findings} one {# open finding} other {# open findings}}',
  'pos.qualification.summary.superseded': 'A newer qualification record supersedes this one.',
  'pos.qualification.summary.gatePending':
    'Holds or external confirmation could not be checked, so this status is shown without a verdict color.',
  'pos.qualification.validity.fromUntil': 'From {from} until {until} (not included)',
  'pos.qualification.validity.from': 'From {from}, no end date recorded',
  'pos.qualification.validity.until': 'Until {until} (not included)',
  'pos.qualification.validity.none': 'No validity interval recorded',
  'pos.qualification.validity.expiresSoon':
    '{days, plural, one {Expires within # day} other {Expires within # days}}',
  'pos.qualification.validity.ended': 'Validity period has ended',

  'pos.qualification.restriction.listLabel': 'Restrictions',
  'pos.qualification.restriction.none': 'No restrictions recorded.',
  'pos.qualification.restriction.loading': 'Loading restrictions…',
  'pos.qualification.restriction.unavailable':
    'Restrictions are not available right now, or you do not have access to them.',
  'pos.qualification.restriction.owner': 'Owner',
  'pos.qualification.restriction.ownerRole': '{name} (role)',
  'pos.qualification.restriction.validUntil': 'Valid until',
  'pos.qualification.restriction.noEnd': 'No end date recorded',

  'pos.change.hold.heading': 'Active operational holds',
  'pos.change.hold.blocks': 'Blocks: {actions}',
  'pos.change.hold.since': 'In effect since {time}',
  'pos.change.hold.releaseConditions': 'Released when:',
  'pos.change.hold.openChangeReview': 'Open change review',
  'pos.change.hold.actionKind.STEP_COMPLETION': 'step completion',
  'pos.change.hold.actionKind.APPROVAL_DECISION': 'approval decisions',
  'pos.change.hold.actionKind.QUALIFICATION_DECISION': 'qualification decisions',
  'pos.change.hold.actionKind.EXTERNAL_APPLICATION': 'external application',
  'pos.change.hold.actionKind.EXECUTION_START': 'starting executions',
  'pos.change.hold.actionKind.ALL_CONTROLLED': 'all controlled actions',
  'pos.change.hold.actionKind.unrecognized': 'unrecognized action ({value})',

  'pos.authority.label': 'Decision authority',
  'pos.authority.internalOnly':
    'Internal record only. ProcedureOS recorded this decision; no external purchasing or production system was updated.',
  'pos.authority.pending': 'Awaiting external confirmation from {system}.',
  'pos.authority.confirmedAt': 'Confirmed by {system} at {time}.',
  'pos.authority.confirmed': 'Confirmed by {system}.',
  'pos.authority.failedWithReason':
    'External application failed ({reason}). The internal decision stands; the external system was not updated.',
  'pos.authority.failed':
    'External application failed. The internal decision stands; the external system was not updated.',
  'pos.authority.unknownSince': 'External result unknown — reconciliation pending since {time}.',
  'pos.authority.unknown': 'External result unknown — reconciliation pending.',
  'pos.authority.notApplicable': 'No external application configured.',
  'pos.authority.referenceAdapter': 'Reference adapter — not a production system',
  'pos.authority.failureCode': 'Failure code: {code}',

  'pos.execution.historical.heading': 'This execution (historical record)',
  'pos.execution.historical.procedure': 'Procedure',
  'pos.execution.historical.procedureVersion': '{name}, version {semver}',
  'pos.execution.historical.outcome': 'Outcome',
  'pos.execution.historical.started': 'Started',
  'pos.execution.historical.ended': 'Ended',
  'pos.execution.historical.note':
    'This records what happened in this run. It does not establish current qualification.',

  'pos.integration.jiraStatusNote':
    'Jira status (work tracking) for {issueKey}: {status}. This does not complete ProcedureOS controls.',
} as const satisfies Record<string, string>;

export type UiKitMessageKey = StatusMessageKey | keyof typeof COMPONENT_MESSAGES_EN;

/** Every ui-kit message key with its English default. */
export const UI_KIT_MESSAGES_EN: Readonly<Record<UiKitMessageKey, string>> = {
  ...STATUS_MESSAGES_EN,
  ...COMPONENT_MESSAGES_EN,
};
