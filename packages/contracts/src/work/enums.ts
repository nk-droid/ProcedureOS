import { z } from 'zod';

/*
 * Work-module enums (S11 design §3.7). Proposed additions to S00 §9 until S00 ratifies them, so
 * they live here and are not exported from the package root.
 */

export const ASSIGNMENT_KINDS = ['PERFORMER', 'APPROVER'] as const;
export const AssignmentKind = z.enum(ASSIGNMENT_KINDS);
export type AssignmentKind = z.output<typeof AssignmentKind>;

export const ASSIGNEE_KINDS = ['USER', 'POOL'] as const;
export const AssigneeKind = z.enum(ASSIGNEE_KINDS);
export type AssigneeKind = z.output<typeof AssigneeKind>;

export const ASSIGNMENT_STATUSES = [
  'POOL_OPEN',
  'ASSIGNED',
  'CLAIMED',
  'COMPLETED',
  'REASSIGNED',
  'CANCELLED',
] as const;
export const AssignmentStatus = z.enum(ASSIGNMENT_STATUSES);
export type AssignmentStatus = z.output<typeof AssignmentStatus>;

/** Statuses of an assignment that can still be acted on. */
export const OPEN_ASSIGNMENT_STATUSES = ['POOL_OPEN', 'ASSIGNED', 'CLAIMED'] as const;

export const ASSIGNMENT_SOURCES = [
  'POLICY',
  'CLAIM',
  'MANUAL',
  'REWORK',
  'REREVIEW',
  'ELIGIBILITY_LOST',
  'ESCALATION',
  'DELEGATION',
  'RELEASE',
] as const;
export const AssignmentSource = z.enum(ASSIGNMENT_SOURCES);
export type AssignmentSource = z.output<typeof AssignmentSource>;

export const ASSIGNMENT_CLOSED_REASONS = [
  'COMPLETED',
  'CANCELLED',
  'REASSIGNED',
  'RESOLVED_BY_OTHERS',
  'RUN_TERMINAL',
  'MIGRATED',
  'SKIPPED',
  'WAIVED',
  'REOPENED',
] as const;
export const AssignmentClosedReason = z.enum(ASSIGNMENT_CLOSED_REASONS);
export type AssignmentClosedReason = z.output<typeof AssignmentClosedReason>;

/** R1 builds `SINGLE`; the others are published so the aggregation type stays open. */
export const APPROVAL_MODES = ['SINGLE', 'PARALLEL', 'QUORUM', 'SEQUENTIAL'] as const;
export const ApprovalMode = z.enum(APPROVAL_MODES);
export type ApprovalMode = z.output<typeof ApprovalMode>;

export const APPROVAL_RECORD_KINDS = ['DECISION', 'WITHDRAWAL'] as const;
export const ApprovalRecordKind = z.enum(APPROVAL_RECORD_KINDS);
export type ApprovalRecordKind = z.output<typeof ApprovalRecordKind>;

export const APPROVAL_COUNT_STATES = [
  'COUNTED',
  'SUPERSEDED_REQUIRES_REVIEW',
  'WITHDRAWN',
  'AFTER_RESOLUTION',
] as const;
export const ApprovalCountState = z.enum(APPROVAL_COUNT_STATES);
export type ApprovalCountState = z.output<typeof ApprovalCountState>;

export const FORM_FIELD_TYPES = [
  'STRING',
  'TEXT',
  'INTEGER',
  'DECIMAL',
  'BOOLEAN',
  'ENUM',
  'MULTI_ENUM',
  'DATE',
  'DATETIME_UTC',
  'ACCOUNT',
  'JIRA_ISSUE_REF',
  'CONFLUENCE_PAGE_REF',
  'EVIDENCE_REF',
  'ATTESTATION',
] as const;
export const FormFieldType = z.enum(FORM_FIELD_TYPES);
export type FormFieldType = z.output<typeof FormFieldType>;

export const FORM_ORIGINS = ['IR_INLINE', 'LIBRARY'] as const;
export const FormOrigin = z.enum(FORM_ORIGINS);
export type FormOrigin = z.output<typeof FormOrigin>;

export const FIELD_SENSITIVITIES = ['PUBLIC', 'INTERNAL', 'CONFIDENTIAL', 'RESTRICTED'] as const;
export const FieldSensitivity = z.enum(FIELD_SENSITIVITIES);
export type FieldSensitivity = z.output<typeof FieldSensitivity>;

export const AGGREGATE_REASON_CODES = [
  'ALL_SLOTS_APPROVED',
  'VETO_REJECT',
  'REQUEST_CHANGES',
  'QUORUM_REACHED',
  'QUORUM_UNREACHABLE',
  'STAGE_NEGATIVE',
] as const;
export const AggregateReasonCode = z.enum(AGGREGATE_REASON_CODES);
export type AggregateReasonCode = z.output<typeof AggregateReasonCode>;

/** Feature flag guarding approval modes other than `SINGLE` (S11 requirements, R2). */
export const WORK_APPROVALS_PARALLEL_FLAG = 'work.approvals.parallel';
