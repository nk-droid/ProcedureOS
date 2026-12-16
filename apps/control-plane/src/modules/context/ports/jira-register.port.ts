import type { AccessContext, Instant } from '@procedureos/contracts';

/**
 * The register adapter's consumer port over the S15 Atlassian gateway (S05 design §4.6, §5.6;
 * IF-10). Every call names its principal explicitly: the invoking user, or the app for approved
 * background sources (CDR-015). The port takes only JQL the adapter rendered from a registered
 * template; no API of S05 accepts JQL from a caller (S05-DR-071).
 */

export type JiraPrincipal =
  | { readonly kind: 'USER'; readonly accountId: string; readonly accessContext: AccessContext }
  | { readonly kind: 'APP'; readonly accessContext: 'APP_SERVICE_PRINCIPAL' };

/** An issue as the gateway returns it; field values are raw Jira JSON. */
export type JiraIssue = {
  /** Numeric issue ID: the identity (S05-DR-002). */
  readonly id: string;
  /** Display only. */
  readonly key: string;
  readonly projectId: string;
  /** e.g. the `updated` timestamp; the source version (S05-DR-003). */
  readonly version: string | null;
  readonly fields: Readonly<Record<string, unknown>>;
  readonly links: readonly { readonly issueId: string; readonly type: string }[];
};

export type JiraSearchPage = {
  readonly issues: readonly JiraIssue[];
  readonly isLast: boolean;
  readonly nextPageToken?: string;
};

/** Gateway failures the adapter maps to outcomes (design §5.6 error mapping). */
export type JiraRegisterErrorCode = 'SOURCE_ACCESS_DENIED' | 'SOURCE_UNAVAILABLE' | 'RATE_LIMITED';

export class JiraRegisterError extends Error {
  readonly code: JiraRegisterErrorCode;
  readonly retryAfterMs: number | undefined;

  constructor(code: JiraRegisterErrorCode, retryAfterMs?: number) {
    super(code);
    this.name = 'JiraRegisterError';
    this.code = code;
    this.retryAfterMs = retryAfterMs;
  }
}

export type JiraRegisterPort = {
  search(
    principal: JiraPrincipal,
    request: {
      readonly jql: string;
      readonly fields: readonly string[];
      readonly pageSize: number;
      readonly pageToken?: string;
    },
    deadline: Instant,
  ): Promise<JiraSearchPage>;
  /** Project ID → whether the principal holds every permission. */
  myPermissions(
    principal: JiraPrincipal,
    projectIds: readonly string[],
    permissions: readonly string[],
  ): Promise<Readonly<Record<string, boolean>>>;
  /** Project ID → whether the project uses an issue security scheme [VERIFY: SPK-03]. */
  issueSecuritySchemes(
    principal: JiraPrincipal,
    projectIds: readonly string[],
  ): Promise<Readonly<Record<string, 'NONE' | 'PRESENT' | 'UNKNOWN'>>>;
  /** The field IDs that exist on the site. */
  fieldMetadata(principal: JiraPrincipal, fieldIds: readonly string[]): Promise<readonly string[]>;
  /** Direct reads for candidate verification. */
  readIssues(
    principal: JiraPrincipal,
    issueIds: readonly string[],
  ): Promise<
    readonly {
      readonly issueId: string;
      readonly result: 'FOUND' | 'NOT_FOUND' | 'DENIED';
      readonly issue?: JiraIssue;
    }[]
  >;
};
