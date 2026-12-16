import type { Clock, TenantId } from '@procedureos/contracts';
import type { JiraPrincipal } from '../../ports/jira-register.port.js';

/**
 * Per-site resolution of the register's field names and project key to Jira IDs. The register
 * data names every field by its exact Jira name and the project by key; the IDs differ per site
 * and are read at runtime (`GET /field`, the project by key), as the invoking principal. Nothing
 * is guessed: a name that is missing or matches more than one field, or an unknown project, makes
 * the affected source unsupported, so its facts are unknown.
 */

export type SiteResolution = {
  /** Logical field key → the site's field ID. */
  readonly fieldIds: Readonly<Record<string, string>>;
  /** Project key → project ID. */
  readonly projectIds: Readonly<Record<string, string>>;
};

export type SiteSource = {
  fieldList(
    principal: JiraPrincipal,
  ): Promise<readonly { readonly id: string; readonly name: string }[]>;
  /** The project's numeric ID, or `null` when the principal cannot see such a project. */
  projectId(principal: JiraPrincipal, key: string): Promise<string | null>;
};

export type SiteResolver = {
  resolve(
    tenantId: TenantId,
    principal: JiraPrincipal,
    need: { readonly fields: readonly string[]; readonly projectKeys: readonly string[] },
  ): Promise<SiteResolution>;
};

/** A required name is missing or ambiguous; `fields` are the logical keys, for the result. */
export class SiteResolutionError extends Error {
  readonly fields: readonly string[];
  readonly problems: readonly {
    readonly name: string;
    readonly problem: 'MISSING' | 'DUPLICATE';
  }[];

  constructor(
    problems: readonly {
      readonly name: string;
      readonly key: string;
      readonly problem: 'MISSING' | 'DUPLICATE';
    }[],
  ) {
    super(
      `CONTEXT_SOURCE_FIELD_UNRESOLVED: ${problems
        .map(
          (p) =>
            `${p.problem === 'MISSING' ? 'no Jira field named' : 'more than one Jira field named'} "${p.name}"`,
        )
        .join('; ')}`,
    );
    this.name = 'SiteResolutionError';
    this.fields = problems.map((p) => p.key);
    this.problems = problems.map(({ name, problem }) => ({ name, problem }));
  }
}

type Entry = {
  readonly at: number;
  /** Logical key → every field ID carrying its name (exactly one is the only good answer). */
  readonly fields: ReadonlyMap<string, readonly string[]>;
  readonly projects: ReadonlyMap<string, string | null>;
};

export const SITE_CACHE_TTL_MS = 10 * 60 * 1000;

/**
 * @param labels logical key → exact Jira field name
 */
export function createSiteResolver(deps: {
  readonly source: SiteSource;
  readonly clock: Clock;
  readonly labels: Readonly<Record<string, string>>;
  readonly ttlMs?: number;
}): SiteResolver {
  const ttl = deps.ttlMs ?? SITE_CACHE_TTL_MS;
  const cache = new Map<string, Entry>();
  const now = () => Date.parse(deps.clock.now());

  async function load(principal: JiraPrincipal, projectKeys: readonly string[]): Promise<Entry> {
    const list = await deps.source.fieldList(principal);
    const fields = new Map<string, readonly string[]>();
    for (const [key, label] of Object.entries(deps.labels)) {
      fields.set(
        key,
        list.filter((f) => f.name === label).map((f) => f.id),
      );
    }
    const projects = new Map<string, string | null>();
    for (const key of projectKeys) projects.set(key, await deps.source.projectId(principal, key));
    return { at: now(), fields, projects };
  }

  const problemsOf = (entry: Entry, need: Parameters<SiteResolver['resolve']>[2]) => [
    ...need.fields.flatMap((key) => {
      const ids = entry.fields.get(key) ?? [];
      return ids.length === 1
        ? []
        : [
            {
              key,
              name: deps.labels[key] ?? key,
              problem: ids.length === 0 ? ('MISSING' as const) : ('DUPLICATE' as const),
            },
          ];
    }),
    ...need.projectKeys.flatMap((key) =>
      typeof entry.projects.get(key) === 'string'
        ? []
        : [{ key: 'projectKey', name: `project ${key}`, problem: 'MISSING' as const }],
    ),
  ];

  return {
    async resolve(tenantId, principal, need) {
      let entry = cache.get(tenantId);
      const usable =
        entry !== undefined &&
        now() - entry.at < ttl &&
        problemsOf(entry, need).length === 0 &&
        need.projectKeys.every((k) => entry?.projects.has(k) === true);
      if (!usable) {
        // Reload on expiry and whenever the cached answer cannot serve this call, so a field the
        // admin has just created is found without waiting out the TTL.
        entry = await load(principal, need.projectKeys);
        const problems = problemsOf(entry, need);
        if (problems.length > 0) {
          cache.delete(tenantId);
          throw new SiteResolutionError(problems);
        }
        cache.set(tenantId, entry);
      }
      const fieldIds: Record<string, string> = {};
      for (const key of need.fields) fieldIds[key] = entry?.fields.get(key)?.[0] ?? '';
      const projectIds: Record<string, string> = {};
      for (const key of need.projectKeys) projectIds[key] = entry?.projects.get(key) ?? '';
      return { fieldIds, projectIds };
    },
  };
}
