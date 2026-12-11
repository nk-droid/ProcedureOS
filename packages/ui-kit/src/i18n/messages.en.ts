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

  'pos.state.loading': 'Loading…',
  'pos.state.retry': 'Try again',
  'pos.state.error.title': 'Something went wrong',
  'pos.state.notAvailable.title': 'This item is not available',
  'pos.state.notAvailable.body':
    'It may not exist, or you may not have access to it. Check the link, or ask the person who shared it.',
  'pos.state.permissionDenied.title': 'You do not have access to this area',
  'pos.state.permissionDenied.body':
    'Your ProcedureOS roles do not include this area. The areas you can use are in the navigation.',
  'pos.state.permissionDenied.requiredRole':
    'To use it, ask a ProcedureOS administrator for the {role} role.',
  'pos.state.stale.title': 'This information changed',
  'pos.state.stale.recordChanged': 'Someone changed this record after you opened it.',
  'pos.state.stale.contextStale.title': 'Decision context changed — review again',
  'pos.state.stale.contextStale':
    'The information this decision relies on changed. Review it again before you continue.',
  'pos.state.stale.dataAge.title': 'This information may be out of date',
  'pos.state.stale.dataAge': 'It has not been refreshed recently.',
  'pos.state.stale.inputKept':
    'Your input is kept and was not submitted again. Refresh, review it, then submit when you are ready.',
  'pos.state.stale.asOf': 'Shown as of {time}.',
  'pos.state.stale.refresh': 'Refresh',
  'pos.state.partial.title': 'Some information could not be loaded',
  'pos.state.partial.missing': 'Not loaded: {sections}.',
  'pos.state.partial.noInference':
    'Nothing is shown or assumed for these sections until they load.',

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

  'pos.fact.value': '{value}',
  'pos.fact.number': '{value, number}',
  'pos.fact.numberWithUnit': '{value, number} {unit}',
  'pos.fact.instant': '{value}',
  'pos.fact.boolean.true': 'Yes',
  'pos.fact.boolean.false': 'No',
  'pos.fact.restricted': 'Restricted — you do not have access to this fact.',
  'pos.fact.restrictedContact': 'Restricted — contact {role} for access.',
  'pos.fact.unknown': 'Unknown — {reason}',
  'pos.fact.stale': 'Stale — checked {checkedAt}',
  'pos.fact.conflict': 'Conflicting values — the sources disagree and need review',
  'pos.fact.unrecognized': 'Unknown — unrecognized fact state ({value})',

  'pos.fact.queryMethod': 'Query method',
  'pos.fact.verificationStatus': 'Verification',
  'pos.fact.provenanceClass': 'Provenance',
  'pos.fact.accessContext': 'Retrieved with',

  'pos.list.noneRecordedWithin': 'None recorded within {scope}',
  'pos.list.notEstablished': 'Not established — coverage: {state}',
  'pos.list.noCoverage': 'Not established — no source coverage was reported',

  'pos.trace.heading': 'Reasoning',
  'pos.trace.kind.FACT': 'Fact',
  'pos.trace.kind.CLAUSE': 'SOP clause',
  'pos.trace.kind.RULE': 'Rule',
  'pos.trace.kind.OBLIGATION': 'Obligation',
  'pos.trace.kind.EVIDENCE_ASSESSMENT': 'Evidence assessment',
  'pos.trace.kind.DECISION': 'Decision',
  'pos.trace.kind.unrecognized': 'Unrecognized item ({value})',
  'pos.trace.kindPrefix': '{kind}:',
  'pos.trace.restrictedNode': 'Restricted — you do not have access to this item.',
  'pos.trace.restrictedNodeContact':
    'Restricted — you do not have access to this item. Contact {role} for details.',
  'pos.trace.noPermittedNodes':
    'You do not have access to the sources behind this decision. Ask your ProcedureOS administrator who can review its reasoning.',
  'pos.trace.noPermittedNodesContact':
    'You do not have access to the sources behind this decision. Contact {roles} to review its reasoning.',
  'pos.trace.source': 'Source: {link}',
  'pos.trace.asOf': 'As of {time}',
  'pos.trace.evaluatedAt': 'Evaluated {time}',
  'pos.trace.decisionId': 'Decision ID: {id}',
  'pos.trace.decisionRevision': 'Decision revision: {revision}',
  'pos.trace.obligationRevision': 'Obligation revision: {revision}',

  'pos.trace.obligation.listLabel': 'Obligations',
  'pos.trace.obligation.none': 'No obligations recorded.',
  'pos.trace.obligation.loading': 'Loading obligations…',
  'pos.trace.obligation.unavailable':
    'Obligations are not available right now, or you do not have access to them.',
  'pos.trace.obligation.lifecycle': 'Applies as',
  'pos.trace.obligation.lifecycle.EXECUTION_GATE': 'Execution gate',
  'pos.trace.obligation.lifecycle.QUALIFICATION_CONDITION': 'Qualification condition',
  'pos.trace.obligation.lifecycle.unrecognized': 'Unrecognized lifecycle ({value})',
  'pos.trace.obligation.activatingFinding': 'Activated by finding',
  'pos.trace.obligation.activatingRule': 'Activated by rule',
  'pos.trace.obligation.requiredEvidence': 'Required evidence',
  'pos.trace.obligation.id': 'Obligation ID: {id}',

  'pos.coverage.heading': 'Context coverage',
  'pos.coverage.notEstablished': 'Context not fully established',
  'pos.coverage.completeWithinScope':
    'Each source below was searched completely within its declared scope. Nothing outside those scopes was checked.',
  'pos.coverage.noSources': 'No sources were checked for this context.',
  'pos.coverage.sources': 'Sources',
  'pos.coverage.declaredScope': 'Declared scope',
  'pos.coverage.accessContext': 'Searched with',

  'pos.time.freshness.checked': 'Checked {relative}',
  'pos.time.freshness.checkedWithLimit': 'Checked {relative} (limit {limit})',
  'pos.time.freshness.stale': 'Stale',
  'pos.time.freshness.unknown': 'Freshness unknown',
  'pos.time.absolute': '({time})',
  'pos.time.duration.seconds': '{count, plural, one {# second} other {# seconds}}',
  'pos.time.duration.minutes': '{count, plural, one {# minute} other {# minutes}}',
  'pos.time.duration.hours': '{count, plural, one {# hour} other {# hours}}',
  'pos.time.duration.days': '{count, plural, one {# day} other {# days}}',

  'pos.qualification.finding.heading': '{key}: {title}',
  'pos.qualification.finding.headingFallback': 'Quality finding',
  'pos.qualification.finding.disposition': 'Disposition',
  'pos.qualification.finding.containment': 'Containment',
  'pos.qualification.finding.correctiveAction': 'Corrective action',
  'pos.qualification.finding.effectiveness': 'Effectiveness',
  'pos.qualification.finding.applicability': 'Applicability',
  'pos.qualification.finding.id': 'Finding ID: {id}',

  'pos.integration.jiraStatusNote':
    'Jira status (work tracking) for {issueKey}: {status}. This does not complete ProcedureOS controls.',
} as const satisfies Record<string, string>;

export type UiKitMessageKey = StatusMessageKey | keyof typeof COMPONENT_MESSAGES_EN;

/** Every ui-kit message key with its English default. */
export const UI_KIT_MESSAGES_EN: Readonly<Record<UiKitMessageKey, string>> = {
  ...STATUS_MESSAGES_EN,
  ...COMPONENT_MESSAGES_EN,
};
