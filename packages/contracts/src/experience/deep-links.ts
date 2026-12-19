import { parseId } from '../ids.js';
import type { IdPrefix, PrefixedId } from '../ids.js';

/**
 * In-app deep links (S17-DR-013, S17-DR-014; S17 design §5.2): a route string such as
 * `/executions/run_…?tab=evidence`, used by the UI router, error remediation
 * (`remediation.deepLink`, S00 §8.7), S16 agent responses and S15 notifications.
 *
 * Zod-free so browser bundles can import it; the schema lives in `deep-links.schema.ts`.
 * Owner: S17 (IF-39).
 */

export const DEEP_LINK_MAX_LENGTH = 2048;

/** A path parameter or query value: an S00 prefixed ID, a closed token set, or a Jira key. */
export type DeepLinkIdSpec<P extends IdPrefix = IdPrefix> = {
  readonly kind: 'id';
  readonly prefix: P;
};
export type DeepLinkEnumSpec<V extends string = string> = {
  readonly kind: 'enum';
  readonly values: readonly V[];
};
export type DeepLinkProjectKeySpec = { readonly kind: 'projectKey' };
/** The remainder of the path, owned by the screen (e.g. the S08 designer). May be empty. */
export type DeepLinkRestSpec = { readonly kind: 'rest' };

export type DeepLinkValueSpec =
  DeepLinkIdSpec | DeepLinkEnumSpec | DeepLinkProjectKeySpec | DeepLinkRestSpec;

export type DeepLinkRouteSpec = {
  /** Literal segments, `:name` parameters and an optional trailing `*` (the `rest` parameter). */
  readonly path: string;
  readonly params: Readonly<Record<string, DeepLinkValueSpec>>;
  readonly query: Readonly<Record<string, DeepLinkIdSpec | DeepLinkEnumSpec>>;
};

const id = <P extends IdPrefix>(prefix: P): DeepLinkIdSpec<P> => ({ kind: 'id', prefix });
const oneOf = <const V extends readonly string[]>(...values: V): DeepLinkEnumSpec<V[number]> => ({
  kind: 'enum',
  values,
});
const PROJECT_KEY: DeepLinkProjectKeySpec = { kind: 'projectKey' };
const REST: DeepLinkRestSpec = { kind: 'rest' };

/** No path parameters or no query keys. */
const NONE: Readonly<Record<string, never>> = {};

function route<
  const Params extends Readonly<Record<string, DeepLinkValueSpec>>,
  const Query extends Readonly<Record<string, DeepLinkIdSpec | DeepLinkEnumSpec>>,
>(
  path: string,
  params: Params,
  query: Query,
): { readonly path: string; readonly params: Params; readonly query: Query } {
  return { path, params, query };
}

export const EXECUTION_TABS = [
  'steps',
  'evidence',
  'approvals',
  'context',
  'deviations',
  'timeline',
  'links',
  'migrations',
] as const;
export const CHANGE_REVIEW_TABS = ['new', 'active', 'historical', 'current'] as const;
export const TASK_QUEUES = ['personal', 'team', 'approval', 'overdue'] as const;
export const EVIDENCE_AUDIT_VIEWS = ['timeline', 'table'] as const;
export const ADMIN_SECTIONS = [
  'installation',
  'scopes',
  'products',
  'graph',
  'agents',
  'sources',
  'jobs',
  'health',
  'retention',
  'audit',
  'settings',
  'roles',
  'sample-data',
  'validation',
] as const;

/**
 * The route grammar (S17 design §5.2). List-screen filter parameters are added here by the screen
 * that owns the filter schema; until then only the listed query keys are valid.
 */
export const DEEP_LINK_ROUTES = {
  overview: route('/overview', NONE, NONE),
  procedures: route('/procedures', NONE, NONE),
  procedure: route('/procedures/:procedureId', { procedureId: id('prc') }, NONE),
  procedureVersion: route(
    '/procedures/:procedureId/versions/:versionId',
    { procedureId: id('prc'), versionId: id('pv') },
    NONE,
  ),
  procedureDraft: route(
    '/procedures/:procedureId/drafts/:draftId',
    { procedureId: id('prc'), draftId: id('drf') },
    NONE,
  ),
  procedureCompare: route(
    '/procedures/:procedureId/compare',
    { procedureId: id('prc') },
    { left: id('pv'), right: id('pv') },
  ),
  designer: route('/designer/*', { rest: REST }, NONE),
  sources: route('/sources', NONE, NONE),
  source: route('/sources/:sourceId', { sourceId: id('src') }, NONE),
  changes: route('/changes', NONE, NONE),
  change: route(
    '/changes/:changeId',
    { changeId: id('chg') },
    { tab: oneOf(...CHANGE_REVIEW_TABS) },
  ),
  changeMigration: route(
    '/changes/:changeId/migrations/:migrationId',
    { changeId: id('chg'), migrationId: id('mig') },
    NONE,
  ),
  executions: route('/executions', NONE, NONE),
  execution: route('/executions/:runId', { runId: id('run') }, { tab: oneOf(...EXECUTION_TABS) }),
  executionStep: route(
    '/executions/:runId/steps/:stepId',
    { runId: id('run'), stepId: id('stp') },
    NONE,
  ),
  qualifications: route('/qualifications', NONE, NONE),
  qualification: route('/qualifications/:recordId', { recordId: id('qlr') }, NONE),
  tasks: route('/tasks', NONE, { queue: oneOf(...TASK_QUEUES) }),
  approvals: route('/approvals', NONE, NONE),
  approval: route('/approvals/:stepId', { stepId: id('stp') }, NONE),
  deviations: route('/deviations', NONE, NONE),
  deviation: route('/deviations/:deviationId', { deviationId: id('dev') }, NONE),
  finding: route('/findings/:findingId', { findingId: id('qfd') }, NONE),
  evidenceAudit: route('/evidence-audit', NONE, { view: oneOf(...EVIDENCE_AUDIT_VIEWS) }),
  dossier: route('/evidence-audit/dossiers/:dossierId', { dossierId: id('dsr') }, NONE),
  intelligence: route('/intelligence', NONE, NONE),
  integrations: route('/integrations', NONE, NONE),
  integrationJob: route('/integrations/jobs/:jobId', { jobId: id('ijb') }, NONE),
  admin: route('/admin', NONE, NONE),
  adminSection: route('/admin/:section', { section: oneOf(...ADMIN_SECTIONS) }, NONE),
  onboarding: route('/onboarding', NONE, NONE),
  project: route('/project/:projectKey', { projectKey: PROJECT_KEY }, NONE),
  issue: route('/issue', NONE, NONE),
  macro: route('/macro', NONE, NONE),
} as const satisfies Readonly<Record<string, DeepLinkRouteSpec>>;

export type DeepLinkRouteName = keyof typeof DEEP_LINK_ROUTES;
export const DEEP_LINK_ROUTE_NAMES = Object.keys(DEEP_LINK_ROUTES) as readonly DeepLinkRouteName[];

type SpecValue<S> =
  S extends DeepLinkIdSpec<infer P>
    ? PrefixedId<P>
    : S extends DeepLinkEnumSpec<infer V>
      ? V
      : string;

type RouteSpecOf<R extends DeepLinkRouteName> = (typeof DEEP_LINK_ROUTES)[R];

export type DeepLinkParams<R extends DeepLinkRouteName> = {
  readonly [K in keyof RouteSpecOf<R>['params']]: SpecValue<RouteSpecOf<R>['params'][K]>;
};
export type DeepLinkQuery<R extends DeepLinkRouteName> = {
  readonly [K in keyof RouteSpecOf<R>['query']]?: SpecValue<RouteSpecOf<R>['query'][K]>;
};

/** A parsed deep link. `query` holds only the keys present in the link. */
export type DeepLink<R extends DeepLinkRouteName = DeepLinkRouteName> = R extends DeepLinkRouteName
  ? {
      readonly route: R;
      readonly params: DeepLinkParams<R>;
      readonly query: DeepLinkQuery<R>;
    }
  : never;

/** Jira project keys: an uppercase letter, then uppercase letters, digits or underscores. */
export const PROJECT_KEY_PATTERN = /^[A-Z][A-Z0-9_]{1,254}$/;
const SEGMENT = /^[A-Za-z0-9_.~-]+$/;

function valueValid(spec: DeepLinkValueSpec, value: string): boolean {
  switch (spec.kind) {
    case 'id':
      return parseId(value, spec.prefix).ok;
    case 'enum':
      return spec.values.includes(value);
    case 'projectKey':
      return PROJECT_KEY_PATTERN.test(value);
    case 'rest':
      return value === '' || value.split('/').every((segment) => SEGMENT.test(segment));
  }
}

type CompiledSegment =
  | { readonly kind: 'literal'; readonly text: string }
  | { readonly kind: 'param'; readonly name: string };

type CompiledRoute = {
  readonly name: DeepLinkRouteName;
  readonly spec: DeepLinkRouteSpec;
  readonly segments: readonly CompiledSegment[];
  /** Name of the trailing `*` parameter, if any. */
  readonly rest: string | undefined;
};

function compile(name: DeepLinkRouteName, spec: DeepLinkRouteSpec): CompiledRoute {
  const parts = spec.path.slice(1).split('/');
  const hasRest = parts.at(-1) === '*';
  const fixed = hasRest ? parts.slice(0, -1) : parts;
  const restName = hasRest
    ? Object.keys(spec.params).find((key) => spec.params[key]?.kind === 'rest')
    : undefined;
  return {
    name,
    spec,
    segments: fixed.map((part) =>
      part.startsWith(':')
        ? { kind: 'param', name: part.slice(1) }
        : { kind: 'literal', text: part },
    ),
    rest: restName,
  };
}

const COMPILED: readonly CompiledRoute[] = DEEP_LINK_ROUTE_NAMES.map((name) =>
  compile(name, DEEP_LINK_ROUTES[name]),
);
const COMPILED_BY_NAME: ReadonlyMap<string, CompiledRoute> = new Map(
  COMPILED.map((compiled) => [compiled.name, compiled]),
);

function matchPath(
  compiled: CompiledRoute,
  segments: readonly string[],
): Record<string, string> | null {
  const { segments: pattern, rest, spec } = compiled;
  if (rest === undefined ? segments.length !== pattern.length : segments.length < pattern.length) {
    return null;
  }
  const params: Record<string, string> = {};
  for (const [index, part] of pattern.entries()) {
    const segment = segments[index];
    if (segment === undefined) return null;
    if (part.kind === 'literal') {
      if (segment !== part.text) return null;
      continue;
    }
    const valueSpec = spec.params[part.name];
    if (valueSpec === undefined || !valueValid(valueSpec, segment)) return null;
    params[part.name] = segment;
  }
  if (rest !== undefined) params[rest] = segments.slice(pattern.length).join('/');
  return params;
}

function decode(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function parseQuery(
  spec: DeepLinkRouteSpec['query'],
  search: string,
): Record<string, string> | null {
  const query: Record<string, string> = {};
  if (search === '') return query;
  for (const pair of search.split('&')) {
    const separator = pair.indexOf('=');
    if (separator <= 0) return null;
    const key = decode(pair.slice(0, separator));
    const value = decode(pair.slice(separator + 1));
    if (key === null || value === null || value === '') return null;
    const valueSpec = Object.hasOwn(spec, key) ? spec[key] : undefined;
    if (valueSpec === undefined || Object.hasOwn(query, key)) return null;
    if (!valueValid(valueSpec, value)) return null;
    query[key] = value;
  }
  return query;
}

/**
 * Parses an in-app route string. Returns `null` for anything outside the grammar: unknown paths,
 * IDs with the wrong prefix or shape, unknown or repeated query keys, values outside their set.
 */
export function parseDeepLink(link: string): DeepLink | null {
  if (link.length > DEEP_LINK_MAX_LENGTH || !link.startsWith('/') || link.includes('#')) {
    return null;
  }
  const questionMark = link.indexOf('?');
  const path = questionMark === -1 ? link : link.slice(0, questionMark);
  const search = questionMark === -1 ? '' : link.slice(questionMark + 1);
  const segments = path.slice(1).split('/');
  if (segments.some((segment) => !SEGMENT.test(segment))) return null;
  for (const compiled of COMPILED) {
    const params = matchPath(compiled, segments);
    if (params === null) continue;
    const query = parseQuery(compiled.spec.query, search);
    if (query === null) return null;
    return { route: compiled.name, params, query } as unknown as DeepLink;
  }
  return null;
}

export class DeepLinkError extends Error {
  override readonly name = 'DeepLinkError';
}

/**
 * Builds the canonical route string (query keys in grammar order). Throws `DeepLinkError` when a
 * parameter or query value is outside the grammar.
 */
export function buildDeepLink<R extends DeepLinkRouteName>(
  routeName: R,
  params: DeepLinkParams<R>,
  query?: DeepLinkQuery<R>,
): string {
  const compiled = COMPILED_BY_NAME.get(routeName);
  if (compiled === undefined) throw new DeepLinkError(`Unknown route ${routeName}`);
  const { spec } = compiled;
  const values = params as Readonly<Record<string, string | undefined>>;
  const segments = compiled.segments.map((part) => {
    if (part.kind === 'literal') return part.text;
    const value = values[part.name];
    const valueSpec = spec.params[part.name];
    if (value === undefined || valueSpec === undefined || !valueValid(valueSpec, value)) {
      throw new DeepLinkError(`Invalid parameter ${part.name} for route ${routeName}`);
    }
    return value;
  });
  if (compiled.rest !== undefined) {
    const rest = values[compiled.rest] ?? '';
    if (!valueValid(REST, rest)) {
      throw new DeepLinkError(`Invalid parameter ${compiled.rest} for route ${routeName}`);
    }
    if (rest !== '') segments.push(rest);
  }
  const path = segments.join('/');
  const queryValues = (query ?? {}) as Readonly<Record<string, string | undefined>>;
  const pairs: string[] = [];
  for (const key of Object.keys(queryValues)) {
    if (!Object.hasOwn(spec.query, key)) {
      throw new DeepLinkError(`Unknown query key ${key} for route ${routeName}`);
    }
  }
  for (const [key, valueSpec] of Object.entries(spec.query)) {
    const value = queryValues[key];
    if (value === undefined) continue;
    if (!valueValid(valueSpec, value)) {
      throw new DeepLinkError(`Invalid query value for ${key} on route ${routeName}`);
    }
    pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`);
  }
  const link = `/${path}${pairs.length === 0 ? '' : `?${pairs.join('&')}`}`;
  if (link.length > DEEP_LINK_MAX_LENGTH) throw new DeepLinkError('Deep link too long');
  return link;
}
