import { z } from 'zod';
import { ENVIRONMENTS } from '../context.js';
import { DataOrigin, IntegrationJobStatus } from '../enums.js';
import { DEAD_LETTER_STATUSES } from '../kernel/dlq.js';
import { BackgroundJobHealth } from '../kernel/jobs.js';
import { zId, zInstant } from '../validation/index.js';
import { zAppVersion } from './lifecycle.js';
import { ATLASSIAN_PRODUCTS, INSTALLATION_STATUSES } from './status.js';

/*
 * The ADM-007 administration overview (`getAdminHealthOverview`, S03 design §5.8; S03-DR-070).
 * One section per provider: S03's installation, S15's scopes, adapter health and failed
 * integration jobs (IF-53), S22's event-processing failures and background work (IF-47), and the
 * S03 permission gaps (T03-025). Every section says whether its data is current (`OK`), the last
 * value a provider gave within 10 minutes (`DEGRADED`) or missing (`UNAVAILABLE`); a missing
 * section carries no data at all, never a stand-in. Contents are IDs, counts, codes and message
 * keys only (S03-AC-030): no payloads, names or free text.
 */

export const OVERVIEW_SECTION_STATUSES = ['OK', 'DEGRADED', 'UNAVAILABLE'] as const;
export type OverviewSectionStatus = (typeof OVERVIEW_SECTION_STATUSES)[number];

/** The sections of the overview, in the order the console shows them. */
export const OVERVIEW_SECTIONS = [
  'installation',
  'scopes',
  'integrations',
  'failedIntegrationJobs',
  'eventProcessingFailures',
  'backgroundJobs',
  'permissionGaps',
] as const;
export type OverviewSection = (typeof OVERVIEW_SECTIONS)[number];

/**
 * Why a section has no current data. `providerUnavailable`: no provider serves it in this release.
 * `providerFailed`: the provider failed or did not answer within 1.5 s, and gave nothing in the
 * last 10 minutes. `providerStale`: it failed or timed out now; its last value is shown, as of
 * the section's `asOf`.
 */
export const OVERVIEW_MESSAGE_KEYS = {
  providerUnavailable: 'pos.admin.providerUnavailable',
  providerFailed: 'pos.admin.providerFailed',
  providerStale: 'pos.admin.providerStale',
} as const;

const zCount = z.number().int().min(0);
/** `pos.<area>.<key>`, as `Err.error.messageKey` (S02 design §4.5). */
const zMessageKey = z
  .string()
  .max(200)
  .regex(/^pos\.[A-Za-z0-9.]{1,195}$/);
/** A catalog code, `TASK_TIMEOUT`, `WORKER_CRASH` or `PERMANENT:<CODE>`; never a message. */
const zFailureCode = z
  .string()
  .max(80)
  .regex(/^[A-Za-z0-9_.:-]{1,80}$/);
/** S15 adapter keys, `adapter:<name>`. */
const zAdapterKey = z
  .string()
  .max(72)
  .regex(/^adapter:[a-z0-9][a-z0-9._-]{0,63}$/);
/** Task keys, e.g. `integration.dispatch`. */
const zTaskKey = z
  .string()
  .max(128)
  .regex(/^[a-z][a-z0-9-]*(\.[a-z0-9-]+)+$/);

/** A section without data, and why. */
const UnavailableSection = z.strictObject({
  status: z.literal('UNAVAILABLE'),
  messageKey: z.enum([
    OVERVIEW_MESSAGE_KEYS.providerUnavailable,
    OVERVIEW_MESSAGE_KEYS.providerFailed,
  ]),
});

/** A section's data as current (`OK`) or as last read within 10 minutes (`DEGRADED`). */
function section<S extends z.core.$ZodLooseShape>(shape: S) {
  return z.discriminatedUnion('status', [
    z.strictObject({ status: z.literal('OK'), asOf: zInstant, ...shape }),
    z.strictObject({
      status: z.literal('DEGRADED'),
      asOf: zInstant,
      messageKey: z.literal(OVERVIEW_MESSAGE_KEYS.providerStale),
      ...shape,
    }),
    UnavailableSection,
  ]);
}

/** S03: the environment, the products the app is installed in, the policy version (§5.8). */
export const InstallationOverview = {
  environment: z.enum(ENVIRONMENTS),
  products: z
    .array(
      z.strictObject({
        product: z.enum(ATLASSIAN_PRODUCTS),
        appVersion: zAppVersion.optional(),
        status: z.enum(INSTALLATION_STATUSES),
      }),
    )
    .max(16),
  policyVersionNo: zCount,
};

/** S15 IF-53: the scopes ProcedureOS requires and whether each is granted. */
export const ScopesOverview = {
  required: z
    .array(
      z.strictObject({
        scope: z
          .string()
          .max(128)
          .regex(/^[a-z][a-z0-9:._-]{0,127}$/),
        granted: z.union([z.boolean(), z.literal('UNKNOWN')]),
        explanationKey: zMessageKey,
      }),
    )
    .max(100),
};

/** S15 `AdapterHealthStatus` (S15 design P-15-04). */
export const ADAPTER_HEALTH_STATUSES = [
  'HEALTHY',
  'DEGRADED',
  'FAILING',
  'UNKNOWN',
  'NOT_APPLICABLE',
] as const;
export type AdapterHealthStatus = (typeof ADAPTER_HEALTH_STATUSES)[number];

/** S15 IF-53: health per adapter. */
export const IntegrationsOverview = {
  adapters: z
    .array(
      z.strictObject({
        key: zAdapterKey,
        health: z.enum(ADAPTER_HEALTH_STATUSES),
        lastCheckedAt: zInstant.optional(),
        dataOrigin: DataOrigin,
      }),
    )
    .max(50),
};

/** At most this many entries of a failure list; the counts cover them all. */
export const OVERVIEW_LATEST_LIMIT = 20;

/** S15 IF-53: integration jobs that failed in the last 7 days, the newest first. */
export const FailedIntegrationJobsOverview = {
  last7dCount: zCount,
  latest: z
    .array(
      z.strictObject({
        jobId: zId('ijb'),
        adapter: zAdapterKey,
        code: zFailureCode,
        status: IntegrationJobStatus,
        at: zInstant,
      }),
    )
    .max(OVERVIEW_LATEST_LIMIT),
};

/** Dead-letter source kinds that are the processing of an event. */
export const EVENT_FAILURE_KINDS = ['EVENT_DELIVERY', 'OUTBOX_FANOUT', 'INBOUND_EVENT'] as const;
export type EventFailureKind = (typeof EVENT_FAILURE_KINDS)[number];

/**
 * IF-47: events whose processing failed for good in the last 24 hours (their dead-letter items),
 * the latest failure first. `eventId` is the outbox event (`obx_`) or the inbound event (`ibe_`).
 */
export const EventProcessingFailuresOverview = {
  last24hCount: zCount,
  latest: z
    .array(
      z.strictObject({
        deadLetterId: zId('dlq'),
        kind: z.enum(EVENT_FAILURE_KINDS),
        eventId: z.union([zId('obx'), zId('ibe')]),
        task: zTaskKey,
        consumerKey: z.string().max(160).optional(),
        code: zFailureCode,
        status: z.enum(DEAD_LETTER_STATUSES),
        at: zInstant,
      }),
    )
    .max(OVERVIEW_LATEST_LIMIT),
};

/** IF-47: the tenant's background work, as `getBackgroundJobHealth` measures it. */
export const BackgroundJobsOverview = {
  jobs: BackgroundJobHealth.shape.jobs,
  outbox: BackgroundJobHealth.shape.outbox,
  deadLetters: BackgroundJobHealth.shape.deadLetters,
};

/** Permission gap kinds (S03-DR-071, S03 design §5.8). */
export const PERMISSION_GAP_KINDS = [
  'MAPPING_UNMAPPED',
  'MAPPING_EMPTY',
  'MAPPING_MEMBERS_LACK_PERMISSION',
  'INACTIVE_PRINCIPAL_HOLDS_ROLE',
  'GROUP_UNRESOLVABLE',
  'GROUP_TRUNCATED',
  'CONTROLLED_PERMISSION_WITHOUT_HOLDER',
  'AUTOMATION_WITHOUT_APP_GRANT',
  'SCOPE_NOT_GRANTED',
  'SELF_GRANTED_CONTROLLED_ROLE',
  'SOD_LEAVES_NO_ELIGIBLE_APPROVER',
  'UPGRADE_PENDING_CONSENT',
] as const;
export type PermissionGapKind = (typeof PERMISSION_GAP_KINDS)[number];

export const PERMISSION_GAP_SEVERITIES = ['HIGH', 'MEDIUM', 'LOW'] as const;
export type PermissionGapSeverity = (typeof PERMISSION_GAP_SEVERITIES)[number];

/** One gap (T03-025): what it is about by reference (`mapping:<key>`, `user:<accountId>`…). */
export const PermissionGap = z.strictObject({
  kind: z.enum(PERMISSION_GAP_KINDS),
  subjectRef: z
    .string()
    .max(200)
    .regex(/^[a-z][a-z_]*:[A-Za-z0-9][A-Za-z0-9:._@/-]{0,190}$/),
  severity: z.enum(PERMISSION_GAP_SEVERITIES),
  messageKey: zMessageKey,
  remediationKey: zMessageKey,
});
export type PermissionGap = z.output<typeof PermissionGap>;

/** S03 T03-025. */
export const PermissionGapsOverview = { gaps: z.array(PermissionGap).max(200) };

/** `getAdminHealthOverview` — `integrations.manage` (which `tenant.admin` implies); no params. */
export const AdminHealthOverview = z.strictObject({
  /** When the overview was assembled. */
  asOf: zInstant,
  installation: section(InstallationOverview),
  scopes: section(ScopesOverview),
  integrations: section(IntegrationsOverview),
  failedIntegrationJobs: section(FailedIntegrationJobsOverview),
  eventProcessingFailures: section(EventProcessingFailuresOverview),
  backgroundJobs: section(BackgroundJobsOverview),
  permissionGaps: section(PermissionGapsOverview),
});
export type AdminHealthOverview = z.output<typeof AdminHealthOverview>;

/** The data of a section when it has some. */
export type OverviewSectionData<K extends OverviewSection> = Omit<
  Exclude<AdminHealthOverview[K], { status: 'UNAVAILABLE' }>,
  'status' | 'asOf' | 'messageKey'
>;
