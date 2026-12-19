import { sha256Canonical } from '@procedureos/contracts';
import type {
  AdapterCapabilities,
  AdapterContext,
  AdapterQuery,
  AdapterRecord,
  AdapterResult,
  CanonicalKey,
  ContextVersionedRef,
  DomainValue,
  RegisterBindingV1,
  TruncationReason,
} from '@procedureos/contracts';
import { MAX_ADAPTER_RETRIES } from '@procedureos/extension-sdk';
import type { ContextAdapter, FieldMappingSetV1 } from '@procedureos/extension-sdk';
import { JiraRegisterError } from '../../ports/jira-register.port.js';
import type { JiraIssue, JiraPrincipal, JiraRegisterPort } from '../../ports/jira-register.port.js';
import { JqlTemplateError, renderJqlTemplate } from './jql-template.js';
import { SiteResolutionError } from './site-resolver.js';
import type { SiteResolver } from './site-resolver.js';

/**
 * `adapter:jira-scoped-quality@1.0.0` (S05 design §5.6; S05-DR-070 – -078). AUTHORITATIVE: it
 * reads the quality registers through registered JQL templates only, pages in a stable order with
 * dedupe and a consistency check, stops at `maxRecords`, `maxPages` or the deadline, and asserts
 * completeness only when it reached the last page untruncated and consistent. Domain values map
 * through the profile's `fm:` set; a value that does not map is `null`. It never throws for
 * upstream failures: they become outcomes (DENIED, UNAVAILABLE, TIMEOUT, PARTIAL).
 *
 * Issue security (design §5.6): `ATTESTED` when the binding carries an admin's attestation
 * (T05-016 thin), else `NONE_CONFIRMED` only when the port reports no scheme on every project,
 * else `UNVERIFIED`.
 */

export const JIRA_REGISTER_ADAPTER_REF = 'adapter:jira-scoped-quality@1.0.0' as ContextVersionedRef;

export const JIRA_REGISTER_CAPABILITIES: AdapterCapabilities = {
  objectTypes: ['JIRA_ISSUE'],
  factFields: [],
  principals: ['INVOKING_USER', 'APP_SERVICE_PRINCIPAL', 'SANDBOX_USER'],
  callPaths: ['GATEWAY_USER', 'GATEWAY_APP'],
  supportsCompletenessAssertion: true,
  supportsDirectRead: true,
  maxRecords: 1000,
  live: true,
};

export type JiraRegisterAdapterConfig = {
  readonly port: JiraRegisterPort;
  /** Registered templates by `jql:` ref (profile data). */
  readonly templates: Readonly<Record<string, string>>;
  /** Logical register key → the site's field ID (fixture manifest, set at setup). */
  readonly fieldIds: Readonly<Record<string, string>>;
  /** `fm:` sets by ref. */
  readonly fieldMappings: Readonly<Record<string, FieldMappingSetV1>>;
  readonly sleep?: (ms: number) => Promise<void>;
  /**
   * Resolves the register's logical field keys and project key to the site's IDs per call. When
   * set, templates, mappings and bindings name logical keys; `projectKey` is the project of the
   * binding's placeholder ID.
   */
  /** Canonical form of a record's scope value (e.g. a revision qualified by its component). */
  readonly scopeValue?: (
    dimension: string,
    value: string,
    recordValues: Readonly<Record<string, string | null>>,
  ) => string;
  readonly site?: { readonly resolver: SiteResolver; readonly projectKey: string };
};

type Completeness = AdapterResult['completeness'];
type Finish = (
  partial: Partial<Omit<AdapterResult, 'completeness'>> & {
    readonly completeness?: Partial<Completeness>;
  },
) => AdapterResult;

const issueKey = (id: string) => `jira:issue:${id}` as CanonicalKey;

/** The one value a raw field holds; a list of one is its element, anything ambiguous is null. */
function single(raw: unknown): unknown {
  if (Array.isArray(raw)) return raw.length === 1 ? (raw[0] as unknown) : null;
  return raw ?? null;
}

function at(fields: Readonly<Record<string, unknown>>, path: string): unknown {
  const [fieldId = '', ...rest] = path.split('.');
  let value: unknown = Object.hasOwn(fields, fieldId) ? fields[fieldId] : undefined;
  for (const segment of rest) {
    value = single(value);
    value =
      value !== null && typeof value === 'object' && Object.hasOwn(value, segment)
        ? (value as Record<string, unknown>)[segment]
        : undefined;
  }
  return single(value);
}

function typed(value: unknown, type: 'string' | 'number' | 'boolean'): DomainValue {
  if (type === 'string') return typeof value === 'string' && value.length <= 1024 ? value : null;
  if (type === 'number') {
    const n = typeof value === 'string' ? Number(value) : value;
    return typeof n === 'number' && Number.isFinite(n) ? n : null;
  }
  if (typeof value === 'boolean') return value;
  return value === 'true' ? true : value === 'false' ? false : null;
}

export class JiraRegisterAdapter implements ContextAdapter {
  readonly ref = JIRA_REGISTER_ADAPTER_REF;
  readonly kind = 'AUTHORITATIVE' as const;
  readonly capabilities = JIRA_REGISTER_CAPABILITIES;
  readonly #config: JiraRegisterAdapterConfig;
  readonly #sleep: (ms: number) => Promise<void>;

  constructor(config: JiraRegisterAdapterConfig) {
    this.#config = config;
    this.#sleep = config.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  }

  async query(ctx: AdapterContext, query: AdapterQuery): Promise<AdapterResult> {
    const started = Date.parse(ctx.clock.now());
    const principal = principalOf(ctx);
    const finish: Finish = (partial) => {
      const now = ctx.clock.now();
      const { completeness, ...rest } = partial;
      return {
        outcome: 'OK',
        records: [],
        access: { permissionLimited: 'NO', issueSecurity: 'N/A' },
        unsupportedFields: [],
        missingScopes: [],
        callPath: principal.kind === 'APP' ? 'GATEWAY_APP' : 'GATEWAY_USER',
        ...rest,
        completeness: {
          assertedComplete: false,
          pagesFetched: 0,
          recordsReturned: rest.records?.length ?? 0,
          truncated: false,
          paginationConsistent: true,
          ...completeness,
        },
        checkedAt: now,
        durationMs: Math.max(0, Date.parse(now) - started),
      };
    };
    switch (query.op) {
      case 'DISCOVER':
        return finish({ outcome: 'UNSUPPORTED_SOURCE' });
      case 'READ':
        return this.#read(principal, query, finish);
      case 'SEARCH':
        return this.#search(ctx, principal, query, finish);
    }
  }

  #mapping(binding: RegisterBindingV1): FieldMappingSetV1 | undefined {
    const ref = binding.domainFieldMappingsRef;
    return Object.hasOwn(this.#config.fieldMappings, ref)
      ? this.#config.fieldMappings[ref]
      : undefined;
  }

  #record(
    issue: JiraIssue,
    binding: RegisterBindingV1 | null,
    mapping: FieldMappingSetV1 | undefined,
  ): AdapterRecord {
    const fields: Record<string, DomainValue> = {};
    for (const [name, spec] of Object.entries(mapping?.fields ?? {})) {
      fields[name] = typed(at(issue.fields, spec.path), spec.type);
    }
    const scopeValues: Record<string, string | null> = {};
    for (const [dim, spec] of Object.entries(binding?.scopeFieldBindings ?? {})) {
      const value = single(at(issue.fields, spec.fieldId));
      scopeValues[dim] = typeof value === 'string' && value.length <= 512 ? value : null;
    }
    const canonical = this.#config.scopeValue;
    if (canonical !== undefined) {
      const raw = { ...scopeValues };
      for (const [dim, value] of Object.entries(raw)) {
        if (value !== null) scopeValues[dim] = canonical(dim, value, raw).slice(0, 512);
      }
    }
    return {
      objectKey: issueKey(issue.id),
      displayKey: issue.key,
      version: issue.version === null ? null : issue.version.slice(0, 64),
      projectId: issue.projectId,
      objectType: 'JIRA_ISSUE',
      fields,
      scopeValues,
      links: issue.links.slice(0, 200).map((l) => ({
        to: issueKey(l.issueId),
        nativeType: l.type.slice(0, 255),
        nativeSource: 'JIRA_ISSUE_LINK',
      })),
    };
  }

  async #read(
    principal: JiraPrincipal,
    query: Extract<AdapterQuery, { op: 'READ' }>,
    finish: Finish,
  ): Promise<AdapterResult> {
    const ids = query.objectKeys.flatMap((k) => {
      const m = /^jira:issue:([0-9]{1,20})$/.exec(k);
      return m?.[1] === undefined ? [] : [m[1]];
    });
    try {
      const results = await this.#config.port.readIssues(principal, ids);
      return finish({
        records: results.flatMap((r) =>
          r.issue === undefined ? [] : [this.#record(r.issue, null, undefined)],
        ),
        readResults: results.map((r) => ({ objectKey: issueKey(r.issueId), result: r.result })),
      });
    } catch (error) {
      return finish({ outcome: outcomeOf(error) });
    }
  }

  async #search(
    ctx: AdapterContext,
    principal: JiraPrincipal,
    query: Extract<AdapterQuery, { op: 'SEARCH' }>,
    finish: Finish,
  ): Promise<AdapterResult> {
    const declared = query.binding;
    const template = Object.hasOwn(this.#config.templates, declared.jqlTemplateRef)
      ? this.#config.templates[declared.jqlTemplateRef]
      : undefined;
    const declaredMapping = this.#mapping(declared);
    if (template === undefined || declaredMapping === undefined) {
      return finish({ outcome: 'UNSUPPORTED_SOURCE' });
    }
    let binding = declared;
    let mapping = declaredMapping;
    let fieldIds = this.#config.fieldIds;
    const site = this.#config.site;
    if (site !== undefined) {
      const head = (path: string) => path.split('.')[0] ?? '';
      const need = new Set([
        ...[...template.matchAll(/\{f\.([a-zA-Z][a-zA-Z0-9]{0,63})\}/g)].map((m) => m[1] ?? ''),
        ...Object.values(declaredMapping.fields).map((f) => head(f.path)),
        ...Object.values(declared.scopeFieldBindings).map((b) => b.fieldId),
      ]);
      let resolved;
      try {
        resolved = await site.resolver.resolve(ctx.tenantId, principal, {
          fields: [...need].sort(),
          projectKeys: [site.projectKey],
        });
      } catch (error) {
        if (error instanceof SiteResolutionError) {
          return finish({ outcome: 'UNSUPPORTED_SOURCE', unsupportedFields: [...error.fields] });
        }
        return finish({ outcome: outcomeOf(error) });
      }
      const physicalOf = (id: string) => resolved.fieldIds[id] ?? id;
      const projectId = resolved.projectIds[site.projectKey];
      fieldIds = resolved.fieldIds;
      binding = {
        ...declared,
        projectIds: projectId === undefined ? declared.projectIds : [projectId],
        scopeFieldBindings: Object.fromEntries(
          Object.entries(declared.scopeFieldBindings).map(([dim, b]) => [
            dim,
            { ...b, fieldId: physicalOf(b.fieldId) },
          ]),
        ),
      };
      mapping = {
        ...declaredMapping,
        fields: Object.fromEntries(
          Object.entries(declaredMapping.fields).map(([name, f]) => {
            const [first = '', ...rest] = f.path.split('.');
            return [name, { ...f, path: [physicalOf(first), ...rest].join('.') }];
          }),
        ),
      };
    }
    const { findingKey = [], ...scope } = query.boundValues;
    let jql: string;
    try {
      jql = `${renderJqlTemplate(template, {
        projectIds: binding.projectIds,
        fieldIds,
        scope,
        findingKeys: findingKey,
      })} ORDER BY id ASC`;
    } catch (error) {
      if (error instanceof JqlTemplateError) return finish({ outcome: 'UNSUPPORTED_SOURCE' });
      throw error;
    }
    const physical = [
      ...new Set([
        ...Object.values(mapping.fields).map((f) => f.path.split('.')[0] ?? ''),
        ...Object.values(binding.scopeFieldBindings).map((b) => b.fieldId),
      ]),
    ].sort();
    const access = await this.#access(
      principal,
      binding.projectIds,
      binding.issueSecurityAttestation,
    );
    const unsupportedFields = await this.#unsupported(principal, physical, mapping, binding);
    const fingerprint = sha256Canonical({
      templateRef: binding.jqlTemplateRef,
      boundValuesHash: sha256Canonical(query.boundValues),
      projectIds: [...binding.projectIds].sort(),
    });

    const maxPages = Math.ceil(binding.maxRecords / binding.pageSize);
    const records: AdapterRecord[] = [];
    const seen = new Set<string>();
    let pages = 0;
    let retries = 0;
    let token: string | undefined;
    let last = false;
    let consistent = true;
    let failure: AdapterResult['outcome'] | undefined;
    let truncation: TruncationReason | undefined;
    while (!last && pages < maxPages) {
      if (Date.parse(ctx.clock.now()) >= Date.parse(ctx.deadline)) {
        truncation = 'DEADLINE';
        break;
      }
      let page;
      try {
        page = await this.#config.port.search(
          principal,
          {
            jql,
            fields: physical,
            pageSize: binding.pageSize,
            ...(token === undefined ? {} : { pageToken: token }),
          },
          ctx.deadline,
        );
      } catch (error) {
        const wait = error instanceof JiraRegisterError ? waitFor(error) : null;
        const outcome = outcomeOf(error);
        if (outcome === 'DENIED' || retries >= MAX_ADAPTER_RETRIES || wait === null) {
          failure = outcome;
          break;
        }
        if (Date.parse(ctx.clock.now()) + wait >= Date.parse(ctx.deadline)) {
          failure = 'TIMEOUT';
          break;
        }
        retries += 1;
        if (wait > 0) await this.#sleep(wait);
        continue;
      }
      pages += 1;
      for (const issue of page.issues) {
        // A repeated ID means the result set moved under us (E3, E4).
        if (seen.has(issue.id)) consistent = false;
        else {
          seen.add(issue.id);
          records.push(this.#record(issue, binding, mapping));
        }
      }
      if (page.isLast) last = true;
      else if (page.nextPageToken === undefined) {
        truncation = 'UPSTREAM_CAP';
        break;
      } else token = page.nextPageToken;
    }
    if (records.length > binding.maxRecords) {
      records.length = binding.maxRecords;
      truncation = 'MAX_RECORDS';
    } else if (!last && failure === undefined && truncation === undefined) {
      truncation = records.length >= binding.maxRecords ? 'MAX_RECORDS' : 'MAX_PAGES';
    }
    let outcome: AdapterResult['outcome'] = failure ?? 'OK';
    if (failure !== undefined && failure !== 'DENIED' && records.length > 0) outcome = 'PARTIAL';
    if (truncation === 'DEADLINE') outcome = records.length > 0 ? 'PARTIAL' : 'TIMEOUT';
    const truncated = truncation !== undefined;
    return finish({
      outcome,
      records,
      access,
      unsupportedFields,
      queryFingerprint: fingerprint,
      // The declared binding may hold a placeholder; later visibility checks need the real project.
      projectIds: binding.projectIds.filter((id) => /^[0-9]{1,20}$/.test(id)),
      completeness: {
        assertedComplete: last && !truncated && consistent && outcome === 'OK',
        pagesFetched: pages,
        recordsReturned: records.length,
        truncated,
        ...(truncation === undefined ? {} : { truncationReason: truncation }),
        paginationConsistent: consistent,
      },
    });
  }

  async #access(
    principal: JiraPrincipal,
    projectIds: readonly string[],
    attestation: RegisterBindingV1['issueSecurityAttestation'],
  ): Promise<AdapterResult['access']> {
    let permissionLimited: AdapterResult['access']['permissionLimited'] = 'NO';
    try {
      const perms = await this.#config.port.myPermissions(principal, projectIds, [
        'BROWSE_PROJECTS',
      ]);
      if (projectIds.some((id) => perms[id] !== true)) permissionLimited = 'YES';
    } catch {
      permissionLimited = 'UNDETERMINABLE';
    }
    if (attestation?.attested === true) return { permissionLimited, issueSecurity: 'ATTESTED' };
    let issueSecurity: AdapterResult['access']['issueSecurity'] = 'UNVERIFIED';
    try {
      const schemes = await this.#config.port.issueSecuritySchemes(principal, projectIds);
      if (projectIds.every((id) => schemes[id] === 'NONE')) issueSecurity = 'NONE_CONFIRMED';
    } catch {
      issueSecurity = 'UNVERIFIED';
    }
    return { permissionLimited, issueSecurity };
  }

  /** Domain fields and scope dimensions whose site field is missing (S05-DR-072). */
  async #unsupported(
    principal: JiraPrincipal,
    physical: readonly string[],
    mapping: FieldMappingSetV1,
    binding: RegisterBindingV1,
  ): Promise<string[]> {
    let present: ReadonlySet<string>;
    try {
      present = new Set(await this.#config.port.fieldMetadata(principal, physical));
    } catch {
      return [];
    }
    const missing = (id: string) => !present.has(id);
    return [
      ...Object.entries(mapping.fields)
        .filter(([, f]) => missing(f.path.split('.')[0] ?? ''))
        .map(([name]) => name),
      ...Object.entries(binding.scopeFieldBindings)
        .filter(([, b]) => missing(b.fieldId))
        .map(([dim]) => dim),
    ].sort();
  }
}

function principalOf(ctx: AdapterContext): JiraPrincipal {
  const p = ctx.principal;
  if (
    ctx.accessContext !== 'APP_SERVICE_PRINCIPAL' &&
    (p.type === 'USER' || p.type === 'AGENT_ON_BEHALF_OF_USER')
  ) {
    return { kind: 'USER', accountId: p.accountId, accessContext: ctx.accessContext };
  }
  return { kind: 'APP', accessContext: 'APP_SERVICE_PRINCIPAL' };
}

/** Retry delay of a retryable failure, `null` when not retryable. */
function waitFor(error: JiraRegisterError): number | null {
  if (error.code === 'RATE_LIMITED') return error.retryAfterMs ?? 1000;
  if (error.code === 'SOURCE_UNAVAILABLE') return 0;
  return null;
}

function outcomeOf(error: unknown): AdapterResult['outcome'] {
  if (!(error instanceof JiraRegisterError)) return 'ERROR';
  if (error.code === 'SOURCE_ACCESS_DENIED') return 'DENIED';
  if (error.code === 'RATE_LIMITED') return 'TIMEOUT';
  return 'UNAVAILABLE';
}
