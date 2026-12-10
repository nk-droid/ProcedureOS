import type { EventDefinition, SpecId } from './events.js';

/**
 * Event catalog snapshot (S00 §11 plus §19.7 additions): every allowed event type and its producer.
 * New names go through PRG-CC; `test/fixtures/s00-event-catalog.txt` is the verbatim source.
 */
export const EVENT_CATALOG = {
  TenantInstalled: 'S03',
  TenantUpgraded: 'S03',
  TenantUninstalled: 'S03',
  RoleAssignmentChanged: 'S03',
  DelegationGranted: 'S03',
  DelegationRevoked: 'S03',
  SourceImported: 'S04',
  SourceVersionDetected: 'S04',
  SourceSyncFailed: 'S04',
  ClauseReviewRecorded: 'S04',
  ExtractionCompleted: 'S07',
  ExtractionFailed: 'S07',
  DraftCompiled: 'S06',
  ProcedureSubmittedForReview: 'S09',
  ProcedureReviewRecorded: 'S09',
  ProcedureVersionPublished: 'S09',
  ProcedureVersionSuspended: 'S09',
  ProcedureVersionRetired: 'S09',
  ProcedureVersionSuperseded: 'S09',
  TestRunCompleted: 'S09',
  ExecutionStarted: 'S10',
  ExecutionStateChanged: 'S10',
  ExecutionCompleted: 'S10',
  StepStateChanged: 'S10',
  ContextSnapshotRecorded: 'S05',
  ObligationsEvaluated: 'S10',
  DecisionSuperseded: 'S10',
  ObligationStatusChanged: 'S10',
  CommandRejected: 'S02',
  TaskAssigned: 'S11',
  TaskReassigned: 'S11',
  ApprovalDecided: 'S11',
  EvidenceSubmitted: 'S12',
  EvidenceAssessmentRecorded: 'S12',
  EvidenceInvalidated: 'S12',
  DeviationRaised: 'S12',
  DeviationClassified: 'S12',
  WaiverDecided: 'S12',
  QualificationScopeResolved: 'S13',
  QualificationDecisionRecorded: 'S13',
  QualificationApplicationRequested: 'S13',
  QualificationApplicationConfirmed: 'S13',
  QualificationApplicationFailed: 'S13',
  QualificationDispositionChanged: 'S13',
  SourceChangeClassified: 'S14',
  ChangeImpactAssessed: 'S14',
  OperationalHoldPlaced: 'S14',
  OperationalHoldReleased: 'S14',
  ChangeDispositionRecorded: 'S14',
  MigrationPlanCreated: 'S14',
  MigrationPlanApproved: 'S14',
  MigrationPlanInvalidated: 'S14',
  MigrationApplied: 'S14',
  IntegrationJobFailed: 'S15',
  IntegrationJobDeadLettered: 'S15',
  AgentDraftCreated: 'S16',
  AgentDraftSubmitted: 'S16',
  AgentDraftRejectedStale: 'S16',
  AuthoringEventRecorded: 'S20',
  TenantSettingsChanged: 'S03',
  TenantStatusChanged: 'S03',
  PrincipalStatusChanged: 'S03',
  AuthorizationPolicyChanged: 'S03',
  DelegationExpired: 'S03',
  SourceSyncRecovered: 'S04',
  ContextStaleDetected: 'S05',
  SubjectMappingChanged: 'S05',
  ExtractionItemDecided: 'S07',
  ReviewItemResolved: 'S07',
  ProcedureCreated: 'S09',
  ProcedureSubmissionWithdrawn: 'S09',
  ProcedureVersionReinstated: 'S09',
  TaskEscalated: 'S11',
  ApprovalWithdrawn: 'S11',
  DeviationStatusChanged: 'S12',
  WaiverStatusChanged: 'S12',
  CapaLinkChanged: 'S12',
  LegalHoldChanged: 'S12',
  QualificationApplicationUnknown: 'S13',
  RequalificationCaseOpened: 'S13',
  QualificationRestrictionBreached: 'S13',
  SourceChangeReviewOpened: 'S14',
  IntegrationJobStatusChanged: 'S15',
  IntegrationJobSucceeded: 'S15',
  IntegrationJobOutcomeUnknown: 'S15',
  IntegrationJobReconciled: 'S15',
  AtlassianProductEventReceived: 'S15',
  ExecutionIssueLinkChanged: 'S15',
  IntegrationConnectionChanged: 'S15',
  AdapterHealthChanged: 'S15',
  ExternalActivityObserved: 'S15',
  GraphConnectorObjectsPublished: 'S15',
  AgentDraftDiscarded: 'S16',
  AgentDraftExpired: 'S16',
  AnalyticsSnapshotRecorded: 'S18',
  ImprovementProposalSubmitted: 'S18',
  ImprovementProposalReviewed: 'S18',
  NamespacePurged: 'S22',
} as const satisfies Record<string, SpecId>;

export type CatalogedEventType = keyof typeof EVENT_CATALOG;

export function isCatalogedEventType(type: string): type is CatalogedEventType {
  return Object.prototype.hasOwnProperty.call(EVENT_CATALOG, type);
}

export class EventRegistryError extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(`Invalid event registry: ${problems.join('; ')}`);
    this.name = 'EventRegistryError';
    this.problems = problems;
  }
}

/** `type@schemaVersion` → definition. */
export type EventRegistry = ReadonlyMap<string, EventDefinition>;

/**
 * Aggregates module event definitions (S02-DR-101). Fails on duplicate `type@schemaVersion`, on
 * types absent from the S00 catalog, and on a producer that does not own the type.
 */
export function buildEventRegistry(definitions: readonly EventDefinition[]): EventRegistry {
  const registry = new Map<string, EventDefinition>();
  const problems: string[] = [];
  for (const definition of definitions) {
    if (registry.has(definition.key)) problems.push(`${definition.key} is defined twice`);
    if (!isCatalogedEventType(definition.type)) {
      problems.push(`${definition.type} is not in the S00 event catalog`);
    } else if (EVENT_CATALOG[definition.type] !== definition.producer) {
      problems.push(
        `${definition.type} is produced by ${EVENT_CATALOG[definition.type]}, not ${definition.producer}`,
      );
    }
    registry.set(definition.key, definition);
  }
  if (problems.length > 0) throw new EventRegistryError(problems);
  return registry;
}
