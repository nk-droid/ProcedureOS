import { z } from 'zod';
import type { Principal } from '../context.js';
import { AccessContext } from '../enums.js';
import type { TenantId } from '../ids.js';
import type { Clock } from '../ports.js';
import type { Instant } from '../time.js';
import { zInstant } from '../validation/index.js';
import {
  AdapterCallPath,
  AdapterOutcome,
  CanonicalKind,
  ContextObjectType,
  TruncationReason,
} from './enums.js';
import {
  zCanonicalKey,
  zContextRef,
  zFactName,
  zFieldMappingRef,
  zJqlTemplateRef,
  zSourceKey,
} from './ids.js';
import { zJiraFieldId } from './mapping.js';
import { zSha256 } from './scope.js';

/**
 * Adapter data contracts (design §4.2; S05-DR-060 – DR-063). The `ContextAdapter` interface and
 * its rules live in `@procedureos/extension-sdk`; these are the shapes it exchanges, validated
 * on every call (S05-DR-062).
 */

/** Records one adapter call may return (`maxRecords ≤ 1000`, S05-DR-070). */
export const MAX_ADAPTER_RECORDS = 1000;
/** Upper bound of a register page (`pageSize ≤ 100`, S05-DR-070). */
export const MAX_PAGE_SIZE = 100;

/** What an adapter can do; exposed through the registry export (S05-DR-063, CDR-018). */
export const AdapterCapabilities = z.strictObject({
  objectTypes: z.array(ContextObjectType).min(1).max(11),
  /** Fact fields the adapter can supply, as `<schema field>` names. */
  factFields: z.array(zFactName).max(64),
  principals: z.array(AccessContext).min(1).max(3),
  callPaths: z.array(AdapterCallPath).min(1).max(5),
  /** `false` for every DISCOVERY adapter (S05-DR-060). */
  supportsCompletenessAssertion: z.boolean(),
  supportsDirectRead: z.boolean(),
  maxRecords: z.number().int().min(1).max(MAX_ADAPTER_RECORDS),
  /** `false` for fixture adapters (`OFFLINE_FIXTURE`, S05-DR-014). */
  live: z.boolean(),
});
export type AdapterCapabilities = z.output<typeof AdapterCapabilities>;

/** A domain value after field mapping: JSON primitives, strings bounded. */
export const zDomainValue = z.union([z.string().max(1024), z.number(), z.boolean(), z.null()]);
export type DomainValue = z.output<typeof zDomainValue>;

/** Issue-security attestation of a register binding (S05-DR-074b). */
export const IssueSecurityAttestation = z.strictObject({
  attested: z.boolean(),
  attestedBy: z.string().max(128),
  attestedAt: zInstant,
  verifiedViaApi: z.boolean(),
  note: z.string().max(500).optional(),
});

/** A tenant's binding of one logical register (design §3.13, S05-DR-070). */
export const RegisterBindingV1 = z.strictObject({
  registerKey: zSourceKey,
  adapterRef: zContextRef('adapter'),
  projectIds: z
    .array(
      z
        .string()
        .max(20)
        .regex(/^[0-9]{1,20}$/),
    )
    .min(1)
    .max(50),
  jqlTemplateRef: zJqlTemplateRef,
  scopeFieldBindings: z.record(
    zFactName,
    z.strictObject({
      fieldId: zJiraFieldId,
      mappingKind: CanonicalKind,
      stableIdExact: z.boolean().optional(),
    }),
  ),
  domainFieldMappingsRef: zFieldMappingRef,
  pageSize: z.number().int().min(1).max(MAX_PAGE_SIZE),
  maxRecords: z.number().int().min(1).max(MAX_ADAPTER_RECORDS),
  issueSecurityAttestation: IssueSecurityAttestation.optional(),
  revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
});
export type RegisterBindingV1 = z.output<typeof RegisterBindingV1>;

/** Everything a call needs; the principal is explicit (D-11). Not serialized. */
export type AdapterContext = {
  readonly tenantId: TenantId;
  readonly accessContext: AccessContext;
  readonly principal: Principal;
  /** Hard deadline of this call (8 s per call, 15 s per resolution, S05-DR-061). */
  readonly deadline: Instant;
  readonly correlationId: string;
  readonly clock: Clock;
  readonly sandbox: boolean;
};

const zScopeValues = z.record(zFactName, z.array(z.string().max(512)).max(50));

export const AdapterQuery = z.discriminatedUnion('op', [
  z.strictObject({
    op: z.literal('SEARCH'),
    sourceKey: zSourceKey,
    binding: RegisterBindingV1,
    /** Dimension → external values bound into the registered template (CONFIDENTIAL). */
    boundValues: zScopeValues,
  }),
  z.strictObject({
    op: z.literal('READ'),
    sourceKey: zSourceKey,
    objectKeys: z.array(zCanonicalKey).min(1).max(200),
  }),
  z.strictObject({
    op: z.literal('DISCOVER'),
    queryRef: zContextRef('graph-query'),
    anchor: zCanonicalKey,
    variables: z.record(
      z.string().max(64),
      z.union([z.string().max(512), z.number(), z.boolean(), z.null()]),
    ),
  }),
]);
export type AdapterQuery = z.output<typeof AdapterQuery>;

export const AdapterRecord = z.strictObject({
  objectKey: zCanonicalKey,
  /** Display only, e.g. a Jira issue key; never identity (S05-DR-002). */
  displayKey: z.string().max(255).optional(),
  version: z.string().max(64).nullable(),
  projectId: z.string().max(20).optional(),
  objectType: ContextObjectType,
  /** Domain fields after field mapping (CONFIDENTIAL). */
  fields: z.record(zFactName, zDomainValue),
  /** Dimension → external value as the record carries it. */
  scopeValues: z.record(zFactName, z.string().max(512).nullable()),
  links: z
    .array(
      z.strictObject({
        to: zCanonicalKey,
        nativeType: z.string().max(255),
        nativeSource: z.string().max(64),
      }),
    )
    .max(200),
  /** CONFIDENTIAL; cached on `context_objects` only, never in snapshots or events. */
  title: z.string().max(1024).optional(),
});
export type AdapterRecord = z.output<typeof AdapterRecord>;

export const AdapterResult = z
  .strictObject({
    outcome: AdapterOutcome,
    records: z.array(AdapterRecord).max(MAX_ADAPTER_RECORDS + MAX_PAGE_SIZE),
    completeness: z.strictObject({
      assertedComplete: z.boolean(),
      pagesFetched: z.number().int().min(0).max(1000),
      recordsReturned: z.number().int().min(0).max(1_000_000),
      truncated: z.boolean(),
      truncationReason: TruncationReason.optional(),
      paginationConsistent: z.boolean(),
    }),
    access: z.strictObject({
      permissionLimited: z.enum(['YES', 'NO', 'UNDETERMINABLE']),
      issueSecurity: z.enum(['NONE_CONFIRMED', 'ATTESTED', 'UNVERIFIED', 'N/A']),
    }),
    readResults: z
      .array(
        z.strictObject({
          objectKey: zCanonicalKey,
          result: z.enum(['FOUND', 'NOT_FOUND', 'DENIED']),
        }),
      )
      .max(200)
      .optional(),
    unsupportedFields: z.array(zFactName).max(64),
    missingScopes: z.array(z.string().max(128)).max(64),
    checkedAt: zInstant,
    durationMs: z.number().int().min(0).max(3_600_000),
    queryFingerprint: zSha256.optional(),
    /** The projects the search really covered, when the adapter resolved them on the site. */
    projectIds: z
      .array(
        z
          .string()
          .max(20)
          .regex(/^[0-9]{1,20}$/),
      )
      .max(50)
      .optional(),
    upstreamQueryId: z.string().max(256).optional(),
    callPath: AdapterCallPath,
  })
  .superRefine((result, ctx) => {
    if (result.completeness.truncated !== (result.completeness.truncationReason !== undefined)) {
      ctx.addIssue({
        code: 'custom',
        path: ['completeness', 'truncationReason'],
        message: 'A truncated result names its reason; a complete one does not',
      });
    }
    if (result.completeness.assertedComplete && result.completeness.truncated) {
      ctx.addIssue({
        code: 'custom',
        path: ['completeness', 'assertedComplete'],
        message: 'A truncated result never asserts completeness (S05-DR-073)',
      });
    }
  });
export type AdapterResult = z.output<typeof AdapterResult>;
