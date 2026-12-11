import { zId, zJsonValue } from '@procedureos/contracts';
import type { JsonValue, PrefixedId } from '@procedureos/contracts';
import type { GatewayMeta } from '../call.js';
import { GatewayError } from '../errors/gateway-error.js';
import { jql } from '../jql/builder.js';
import type { Jql } from '../jql/builder.js';
import type { JiraOperation } from './operation.js';
import { isGatewayCode } from './operation.js';
import { JIRA_PATHS, NUMERIC_ID, requireMatch } from './paths.js';
import { ISSUE_PROPERTY_MAX_BYTES, zIgnoredBody, zIssueProperty } from './schemas.js';

/**
 * The ProcedureOS issue property (S15-DR-037/039): `procedureos.intent` makes issue creation
 * findable before a retry; R2 status reflection writes its summary under the same key. Whether
 * Jira indexes it for JQL is SPK-03 Q05; the label is the fallback (risk R-15-03).
 */

/** [VERIFY: SPK-03 Q05] */
export const JIRA_PROPERTY_KEY = 'procedureos';
export type JiraPropertyKey = typeof JIRA_PROPERTY_KEY;
/** `searchAlias` the manifest's `jira:entityProperty` declares for `intent.jobId` (design §2.3). [VERIFY: SPK-03 Q05] */
export const JIRA_INTENT_SEARCH_ALIAS = 'posIntentJob';

/** The job and key a create carries, so reconciliation can find what a lost response created. */
export type WorkItemIntent = {
  readonly jobId: PrefixedId<'ijb'>;
  /** `ik1:<sha256>` (design §6.1). */
  readonly idempotencyKey: string;
};

const IDEMPOTENCY_KEY = /^[A-Za-z0-9:_.-]{1,128}$/;
const zJobId = zId('ijb');
const zPropertyValue = zJsonValue({ maxBytes: ISSUE_PROPERTY_MAX_BYTES });

export function requireIntent(intent: WorkItemIntent): WorkItemIntent {
  if (!zJobId.safeParse(intent.jobId).success) throw new GatewayError('VALIDATION_FAILED');
  return {
    jobId: intent.jobId,
    idempotencyKey: requireMatch(intent.idempotencyKey, IDEMPOTENCY_KEY),
  };
}

/** The fallback label for an intent, `pos-ijb-<jobId>`. [VERIFY: SPK-03 Q05] */
export const intentFallbackLabel = (jobId: PrefixedId<'ijb'>): string => `pos-ijb-${jobId}`;

/**
 * JQL that finds the issues a create intent produced, oldest first (design §6.4): by the indexed
 * property path, by its search alias, or by the fallback label.
 */
export function intentLookupJql(
  jobId: PrefixedId<'ijb'>,
  via: 'PROPERTY' | 'ALIAS' | 'LABEL',
): Jql {
  if (!zJobId.safeParse(jobId).success) throw new GatewayError('VALIDATION_FAILED');
  const field =
    via === 'LABEL'
      ? 'labels'
      : via === 'ALIAS'
        ? jql.alias(JIRA_INTENT_SEARCH_ALIAS)
        : jql.issueProperty(JIRA_PROPERTY_KEY, 'intent.jobId');
  const value = via === 'LABEL' ? intentFallbackLabel(jobId) : jobId;
  return jql.query(jql.eq(field, value), [{ field: 'created', direction: 'ASC' }]);
}

const PROPERTY_KEY = new RegExp(`^${JIRA_PROPERTY_KEY}$`);
/** The one key this client reads and writes, checked at runtime too. */
const requireKey = (key: JiraPropertyKey): string => requireMatch(key, PROPERTY_KEY);

/** Writes the property (an upsert, so retrying is safe). Values are at most 32 KiB of JSON. */
export async function setIssueProperty(
  op: JiraOperation,
  issueId: string,
  key: JiraPropertyKey,
  value: JsonValue,
): Promise<{ meta: GatewayMeta }> {
  const id = requireMatch(issueId, NUMERIC_ID);
  const parsed = zPropertyValue.safeParse(value);
  if (!parsed.success) throw new GatewayError('VALIDATION_FAILED');
  const result = await op.execute({
    product: 'JIRA',
    method: 'PUT',
    path: JIRA_PATHS.issueProperty(id, requireKey(key)),
    body: parsed.data,
    operation: 'jira.setIssueProperty',
    kind: 'WRITE',
    schema: zIgnoredBody,
  });
  return { meta: result.meta };
}

/**
 * The property's value, or `null` when Jira answers 404. A 404 does not say whether the property
 * or the issue is missing; callers that need to know read the issue. [VERIFY: SPK-03 Q05]
 */
export async function getIssueProperty(
  op: JiraOperation,
  issueId: string,
  key: JiraPropertyKey,
): Promise<{ value: JsonValue | null; meta: GatewayMeta }> {
  const id = requireMatch(issueId, NUMERIC_ID);
  try {
    const result = await op.execute({
      product: 'JIRA',
      method: 'GET',
      path: JIRA_PATHS.issueProperty(id, requireKey(key)),
      operation: 'jira.getIssueProperty',
      kind: 'READ',
      schema: zIssueProperty,
    });
    return { value: result.value, meta: result.meta };
  } catch (error) {
    if (isGatewayCode(error, 'NOT_FOUND')) return { value: null, meta: op.local() };
    throw error;
  }
}
