import type { Instant } from '@procedureos/contracts';
import { JiraRegisterError } from '../../ports/jira-register.port.js';
import type {
  JiraIssue,
  JiraPrincipal,
  JiraRegisterPort,
  JiraSearchPage,
} from '../../ports/jira-register.port.js';

/**
 * An in-memory Jira register behind the consumer port. Search ignores the JQL text (the template
 * tests cover rendering) and pages the configured issues in ID order; scripted failures and
 * page mutations exercise the edge cases (E3, E4, 429).
 */
export type FakeJiraOptions = {
  readonly issues?: readonly JiraIssue[];
  readonly browse?: Readonly<Record<string, boolean>>;
  readonly security?: Readonly<Record<string, 'NONE' | 'PRESENT' | 'UNKNOWN'>>;
  readonly fields?: readonly string[];
  /** Thrown by the nth search call (0-based), in order. */
  readonly failures?: Readonly<Record<number, JiraRegisterError>>;
  /** Issues to show again on a later page (a moved or duplicated issue). */
  readonly repeatOnPage?: Readonly<Record<number, readonly string[]>>;
};

export class FakeJira implements JiraRegisterPort {
  readonly searches: {
    readonly jql: string;
    readonly principal: JiraPrincipal;
    readonly pageToken?: string;
  }[] = [];
  readonly #options: FakeJiraOptions;
  #calls = 0;

  constructor(options: FakeJiraOptions = {}) {
    this.#options = options;
  }

  search(
    principal: JiraPrincipal,
    request: { readonly jql: string; readonly pageSize: number; readonly pageToken?: string },
    _deadline: Instant,
  ): Promise<JiraSearchPage> {
    const call = this.#calls++;
    const failure = this.#options.failures?.[call];
    if (failure !== undefined) return Promise.reject(failure);
    this.searches.push({
      jql: request.jql,
      principal,
      ...(request.pageToken === undefined ? {} : { pageToken: request.pageToken }),
    });
    const issues = [...(this.#options.issues ?? [])].sort((a, b) => Number(a.id) - Number(b.id));
    const start = request.pageToken === undefined ? 0 : Number(request.pageToken);
    const pageIndex = Math.floor(start / request.pageSize);
    const page = issues.slice(start, start + request.pageSize);
    const repeated = (this.#options.repeatOnPage?.[pageIndex] ?? []).flatMap((id) =>
      issues.filter((i) => i.id === id),
    );
    const next = start + request.pageSize;
    return Promise.resolve({
      issues: [...repeated, ...page],
      isLast: next >= issues.length,
      ...(next >= issues.length ? {} : { nextPageToken: String(next) }),
    });
  }

  myPermissions(
    _p: JiraPrincipal,
    projectIds: readonly string[],
  ): Promise<Record<string, boolean>> {
    return Promise.resolve(
      Object.fromEntries(projectIds.map((id) => [id, this.#options.browse?.[id] ?? true])),
    );
  }

  issueSecuritySchemes(
    _p: JiraPrincipal,
    projectIds: readonly string[],
  ): Promise<Record<string, 'NONE' | 'PRESENT' | 'UNKNOWN'>> {
    return Promise.resolve(
      Object.fromEntries(projectIds.map((id) => [id, this.#options.security?.[id] ?? 'NONE'])),
    );
  }

  fieldMetadata(_p: JiraPrincipal, fieldIds: readonly string[]): Promise<string[]> {
    const present = this.#options.fields;
    return Promise.resolve(
      present === undefined ? [...fieldIds] : fieldIds.filter((f) => present.includes(f)),
    );
  }

  readIssues(_p: JiraPrincipal, issueIds: readonly string[]) {
    return Promise.resolve(
      issueIds.map((issueId) => {
        const issue = this.#options.issues?.find((i) => i.id === issueId);
        return issue === undefined
          ? { issueId, result: 'NOT_FOUND' as const }
          : { issueId, result: 'FOUND' as const, issue };
      }),
    );
  }
}

export { JiraRegisterError };
