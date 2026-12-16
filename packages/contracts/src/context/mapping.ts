import { z } from 'zod';
import { MappingMethod } from '../enums.js';
import { zInstant } from '../validation/index.js';
import {
  CanonicalKind,
  ExternalRefType,
  MappingConflictStatus,
  MappingExternalSystem,
  MappingResolutionState,
  MappingSuggester,
  SubjectMappingStatus,
} from './enums.js';
import { zSmpId } from './ids.js';
import { zCanonicalId } from './scope.js';

/**
 * Subject mappings and identity resolution (CDR-002, S05-DR-050 – DR-057, design §3.4, §4.2;
 * IF-17). Only `STABLE_ID_EXACT` and `REVIEWED_MAPPING` establish applicability; an
 * `UNREVIEWED_CANDIDATE` never does, whatever its similarity.
 */

/** Methods that establish applicability (S05-DR-051). */
export const ESTABLISHING_MAPPING_METHODS = ['STABLE_ID_EXACT', 'REVIEWED_MAPPING'] as const;

export function isEstablishingMethod(method: MappingMethod): boolean {
  return (ESTABLISHING_MAPPING_METHODS as readonly string[]).includes(method);
}

/** Longest stored external value (design §3.4). */
export const EXTERNAL_VALUE_MAX_LENGTH = 512;

/** ASCII whitespace: space, tab, line feed, form feed, carriage return (WHATWG). */
const ASCII_WHITESPACE_EDGES = /^[\t\n\f\r ]+|[\t\n\f\r ]+$/g;

/**
 * The comparison form of an external value (S05-DR-052): ASCII whitespace trimmed at both ends,
 * case and inner whitespace preserved. Non-ASCII spaces (e.g. U+00A0) are kept.
 */
export function normalizeExternalValue(value: string): string {
  return value.replace(ASCII_WHITESPACE_EDGES, '');
}

/** Jira field IDs a binding or mapping may name (S05-DR-071). */
export const JIRA_FIELD_ID_PATTERN = /^(customfield_\d{1,10}|[a-z][a-zA-Z]{1,40})$/;
export const zJiraFieldId = z.string().max(64).regex(JIRA_FIELD_ID_PATTERN);

export const zExternalValue = z.string().min(1).max(EXTERNAL_VALUE_MAX_LENGTH);

/** `resolveSubject` query (design §4.2). `at` is the caller's evaluation time (S05-DR-057). */
export const ResolveSubjectQuery = z.strictObject({
  canonicalKind: CanonicalKind,
  externalSystem: MappingExternalSystem,
  externalRefType: ExternalRefType,
  externalFieldKey: zJiraFieldId.optional(),
  externalValue: zExternalValue,
  at: zInstant,
});
export type ResolveSubjectQuery = z.output<typeof ResolveSubjectQuery>;

export const ExternalRef = z.strictObject({
  system: MappingExternalSystem,
  refType: ExternalRefType,
  fieldKey: zJiraFieldId.optional(),
  value: zExternalValue,
});
export type ExternalRef = z.output<typeof ExternalRef>;

/** `resolveScopeDimensions` query: each dimension gives a canonical ID or an external value. */
export const ResolveScopeDimensionsQuery = z.strictObject({
  dimensions: z
    .array(
      z.strictObject({
        dimension: z.string().max(64),
        canonicalKind: CanonicalKind,
        canonicalId: zCanonicalId.optional(),
        external: ExternalRef.optional(),
      }),
    )
    .max(16),
  at: zInstant,
});
export type ResolveScopeDimensionsQuery = z.output<typeof ResolveScopeDimensionsQuery>;

/** `externalValuesFor` query: the external values that stand for a canonical subject at `at`. */
export const ExternalValuesForQuery = z.strictObject({
  canonicalKind: CanonicalKind,
  canonicalId: zCanonicalId,
  externalSystem: MappingExternalSystem,
  externalRefType: ExternalRefType.optional(),
  externalFieldKey: zJiraFieldId.optional(),
  at: zInstant,
});
export type ExternalValuesForQuery = z.output<typeof ExternalValuesForQuery>;

const zVersion = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);

export const SubjectResolutionResult = z.strictObject({
  state: MappingResolutionState,
  /** Distinct canonical IDs the establishing mappings valid at `at` point to, sorted. */
  canonicalIds: z.array(zCanonicalId).max(100),
  /** Every establishing mapping consulted, valid or expired (S05-DR-056). */
  mappings: z
    .array(
      z.strictObject({
        id: zSmpId,
        version: zVersion,
        method: MappingMethod,
        validFrom: zInstant,
        validUntil: zInstant.optional(),
      }),
    )
    .max(100),
  /** Candidates never establish applicability (S05-DR-051). */
  candidates: z
    .array(
      z.strictObject({
        id: zSmpId,
        canonicalId: zCanonicalId,
        suggestedBy: MappingSuggester.nullable(),
      }),
    )
    .max(100),
});
export type SubjectResolutionResult = z.output<typeof SubjectResolutionResult>;

export const ExternalValuesResult = z.strictObject({
  values: z.array(zExternalValue).max(100),
  mappingIds: z.array(zSmpId).max(100),
  state: MappingResolutionState,
});
export type ExternalValuesResult = z.output<typeof ExternalValuesResult>;

/** A mapping version as `listSubjectMappings` and the S13 contract test see it. */
export const SubjectMappingView = z.strictObject({
  id: zSmpId,
  lineageId: zSmpId,
  version: zVersion,
  supersedesId: zSmpId.nullable(),
  canonicalKind: CanonicalKind,
  canonicalId: zCanonicalId,
  externalSystem: MappingExternalSystem,
  externalRefType: ExternalRefType,
  externalFieldKey: zJiraFieldId.nullable(),
  externalValue: zExternalValue,
  mappingMethod: MappingMethod,
  suggestedBy: MappingSuggester.nullable(),
  validFrom: zInstant,
  validUntil: zInstant.nullable(),
  status: SubjectMappingStatus,
  conflictStatus: MappingConflictStatus,
});
export type SubjectMappingView = z.output<typeof SubjectMappingView>;

/** Rationale length bounds of a mapping proposal or review (design §4.3). */
export const zMappingRationale = z.string().min(10).max(2000);

/** Aggregate type of the mapping events and audit rows. */
export const SUBJECT_MAPPING_AGGREGATE = 'subject_mapping';

/**
 * `proposeSubjectMapping` (T05-009, thin): an establishing proposal (`REVIEWED_MAPPING`, waits for
 * a reviewer who is not the proposer) or a candidate (`UNREVIEWED_CANDIDATE`, never establishes).
 * Stable-ID values need no mapping: they are their own canonical ID (S05-DR-052).
 */
export const ProposeSubjectMappingPayload = z.strictObject({
  canonicalKind: CanonicalKind,
  canonicalId: zCanonicalId,
  externalSystem: MappingExternalSystem,
  externalRefType: ExternalRefType,
  externalFieldKey: zJiraFieldId.optional(),
  externalValue: zExternalValue,
  mappingMethod: z.enum(['REVIEWED_MAPPING', 'UNREVIEWED_CANDIDATE']).default('REVIEWED_MAPPING'),
  rationale: zMappingRationale,
  validFrom: zInstant.optional(),
  validUntil: zInstant.optional(),
});
export type ProposeSubjectMappingPayload = z.output<typeof ProposeSubjectMappingPayload>;

export const ProposeSubjectMappingResult = z.strictObject({
  mappingId: zSmpId,
  lineageId: zSmpId,
  status: SubjectMappingStatus,
  /** Establishing mappings in force for the same value that name another canonical ID. */
  conflictsWith: z.array(zSmpId).max(100),
});
export type ProposeSubjectMappingResult = z.output<typeof ProposeSubjectMappingResult>;

/** `reviewSubjectMapping`: reviewer ≠ proposer (S05-DR-053; IF-09 `REQUESTER_SELF_APPROVAL`). */
export const ReviewSubjectMappingPayload = z.strictObject({
  mappingId: zSmpId,
  decision: z.enum(['APPROVE', 'REJECT']),
  rationale: zMappingRationale,
});
export type ReviewSubjectMappingPayload = z.output<typeof ReviewSubjectMappingPayload>;

export const ReviewSubjectMappingResult = z.strictObject({
  /** The `REVIEWED_MAPPING` version on approval; the rejected proposal otherwise. */
  mappingId: zSmpId,
  lineageId: zSmpId,
  version: zVersion,
  status: SubjectMappingStatus,
  conflictStatus: MappingConflictStatus,
  /** Every row flagged `CONFLICT_DETECTED` by this approval (S05-DR-054), the new one included. */
  conflictingMappingIds: z.array(zSmpId).max(100),
});
export type ReviewSubjectMappingResult = z.output<typeof ReviewSubjectMappingResult>;
