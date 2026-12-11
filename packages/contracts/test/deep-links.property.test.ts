import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  DEEP_LINK_MAX_LENGTH,
  DEEP_LINK_ROUTES,
  DEEP_LINK_ROUTE_NAMES,
  DeepLinkError,
  buildDeepLink,
  parseDeepLink,
} from '../src/experience/deep-links.js';
import type {
  DeepLink,
  DeepLinkRouteName,
  DeepLinkValueSpec,
} from '../src/experience/deep-links.js';
import { DeepLinkPath } from '../src/experience/deep-links.schema.js';

/** S02-DR-117: properties run over at least 10,000 generated values. */
const RUNS = 10_000;
const ULID_A = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const RUN = `run_${ULID_A}` as const;
const STEP = `stp_${ULID_A}` as const;

const ulid = fc.stringMatching(/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
const segment = fc.stringMatching(/^[A-Za-z0-9_.~-]{1,12}$/);

function valueOf(spec: DeepLinkValueSpec): fc.Arbitrary<string> {
  switch (spec.kind) {
    case 'id':
      return ulid.map((value) => `${spec.prefix}_${value}`);
    case 'enum':
      return fc.constantFrom(...spec.values);
    case 'projectKey':
      return fc.stringMatching(/^[A-Z][A-Z0-9_]{1,9}$/);
    case 'rest':
      return fc.array(segment, { maxLength: 4 }).map((parts) => parts.join('/'));
  }
}

function recordOf(
  specs: Readonly<Record<string, DeepLinkValueSpec>>,
  optional: boolean,
): fc.Arbitrary<Readonly<Record<string, string | undefined>>> {
  const model = Object.fromEntries(
    Object.entries(specs).map(([key, spec]) => [key, valueOf(spec)]),
  );
  return optional ? fc.record(model, { requiredKeys: [] }) : fc.record(model);
}

const deepLink: fc.Arbitrary<DeepLink> = fc
  .constantFrom(...DEEP_LINK_ROUTE_NAMES)
  .chain((route) =>
    fc
      .tuple(
        recordOf(DEEP_LINK_ROUTES[route].params, false),
        recordOf(DEEP_LINK_ROUTES[route].query, true),
      )
      .map(([params, query]) => ({ route, params, query }) as unknown as DeepLink),
  );

/** The untyped signature, for links whose route is only known at run time. */
const looseBuild: (
  route: DeepLinkRouteName,
  params: Readonly<Record<string, string>>,
  query?: Readonly<Record<string, string | undefined>>,
) => string = buildDeepLink;
const build = (link: DeepLink): string => looseBuild(link.route, link.params, link.query);

// 10,000-run properties can exceed the default 5 s when the whole monorepo tests in parallel.
describe('deep links (S17-DR-013, S17-DR-014)', { timeout: 60_000 }, () => {
  it('round-trips every generated route: parseDeepLink(buildDeepLink(x)) equals x', () => {
    fc.assert(
      fc.property(deepLink, (link) => {
        expect(parseDeepLink(build(link))).toEqual(link);
      }),
      { numRuns: RUNS },
    );
  });

  it('builds canonical strings that are stable under a second round trip', () => {
    fc.assert(
      fc.property(deepLink, (link) => {
        const text = build(link);
        const parsed = parseDeepLink(text);
        expect(parsed === null ? null : build(parsed)).toBe(text);
      }),
      { numRuns: 1_000 },
    );
  });

  it('parses the issue-panel deep link from S17-AC-005', () => {
    expect(parseDeepLink(`/executions/${RUN}?tab=evidence`)).toEqual({
      route: 'execution',
      params: { runId: RUN },
      query: { tab: 'evidence' },
    });
    expect(parseDeepLink(`/executions/${RUN}/steps/${STEP}`)).toEqual({
      route: 'executionStep',
      params: { runId: RUN, stepId: STEP },
      query: {},
    });
    expect(buildDeepLink('tasks', {}, { queue: 'overdue' })).toBe('/tasks?queue=overdue');
    expect(buildDeepLink('designer', { rest: '' })).toBe('/designer');
    expect(buildDeepLink('adminSection', { section: 'sample-data' })).toBe('/admin/sample-data');
  });

  it.each([
    ['malformed ID', '/executions/run_X'],
    ['lowercase ULID', `/executions/run_${ULID_A.toLowerCase()}`],
    ['wrong prefix', `/executions/prc_${ULID_A}`],
    ['unknown prefix', `/executions/zzz_${ULID_A}`],
    ['unknown route', '/nowhere'],
    ['root', '/'],
    ['empty', ''],
    ['relative', 'overview'],
    ['trailing slash', '/overview/'],
    ['double slash', '//overview'],
    ['fragment', '/overview#top'],
    ['unknown query key', '/overview?tab=steps'],
    ['value outside set', `/executions/${RUN}?tab=secrets`],
    ['repeated key', `/executions/${RUN}?tab=steps&tab=evidence`],
    ['empty value', `/executions/${RUN}?tab=`],
    ['bad escape', `/executions/${RUN}?tab=%E0%A4%A`],
    ['admin section outside set', '/admin/secrets'],
    ['lowercase project key', '/project/abc'],
    ['encoded slash in path', '/procedures/prc%2F01'],
    ['too long', `/designer/${'a'.repeat(DEEP_LINK_MAX_LENGTH)}`],
  ])('rejects a %s', (_reason, link) => {
    expect(parseDeepLink(link)).toBeNull();
  });

  it('refuses to build links outside the grammar', () => {
    expect(() => buildDeepLink('execution', { runId: 'run_X' })).toThrow(DeepLinkError);
    expect(() => looseBuild('execution', { runId: RUN }, { tab: 'secrets' })).toThrow(
      DeepLinkError,
    );
    expect(() => looseBuild('overview', {}, { tab: 'steps' })).toThrow(DeepLinkError);
    expect(() => looseBuild('execution', {})).toThrow(DeepLinkError);
    expect(() => buildDeepLink('designer', { rest: 'a//b' })).toThrow(DeepLinkError);
  });

  it('declares a value spec for every path parameter and nothing else', () => {
    for (const name of DEEP_LINK_ROUTE_NAMES) {
      const { path, params } = DEEP_LINK_ROUTES[name];
      const declared = path
        .split('/')
        .filter((part) => part.startsWith(':'))
        .map((part) => part.slice(1));
      const rest = path.endsWith('/*') ? ['rest'] : [];
      expect(Object.keys(params).sort()).toEqual([...declared, ...rest].sort());
    }
  });

  it('gives every route a distinct path', () => {
    const paths = DEEP_LINK_ROUTE_NAMES.map((name) => DEEP_LINK_ROUTES[name].path);
    expect(new Set(paths).size).toBe(paths.length);
  });

  it('exposes a schema for producers of deep links', () => {
    expect(DeepLinkPath.safeParse(`/executions/${RUN}?tab=evidence`).success).toBe(true);
    expect(DeepLinkPath.safeParse('/executions/run_X').success).toBe(false);
    expect(DeepLinkPath.safeParse('https://example.com/overview').success).toBe(false);
  });
});
