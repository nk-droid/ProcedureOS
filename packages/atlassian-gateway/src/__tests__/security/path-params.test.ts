import { describe, expect, it } from 'vitest';
import { intBetween, seededRandom } from '../../../test/support/prng.js';
import { CLOUD_ID, LOOKALIKES, codeOf, securityGateway } from '../../../test/support/security.js';
import type { SecurityGateway } from '../../../test/support/security.js';

/**
 * T15-033, S15-DR-019: every client method that takes an identifier, fuzzed over the production
 * pipeline (Forge Remote transport, fetch faked). Validators are ASCII-only: a value is accepted
 * exactly when the oracle below accepts it, and anything else, Unicode look-alike digits and
 * letters included, is `VALIDATION_FAILED` with no request sent. The oracle tests characters by
 * code-point range rather than reusing the validators' regular expressions.
 */

const RUNS_PER_METHOD = 150;

const inRange = (c: string, low: string, high: string): boolean =>
  c.length === 1 && c >= low && c <= high;
const isDigit = (c: string): boolean => inRange(c, '0', '9');
const isUpper = (c: string): boolean => inRange(c, 'A', 'Z');
const isAlnum = (c: string): boolean => isDigit(c) || isUpper(c) || inRange(c, 'a', 'z');
const chars = (s: string): string[] => Array.from(s);
const lengthIn = (s: string, min: number, max: number): boolean =>
  s.length >= min && s.length <= max;

const ORACLE = {
  numericId: (s: string) => lengthIn(s, 1, 20) && chars(s).every(isDigit),
  projectKey: (s: string) =>
    lengthIn(s, 1, 255) &&
    chars(s).every((c, i) => (i === 0 ? isUpper(c) : isUpper(c) || isDigit(c) || c === '_')),
  issueKey: (s: string) => {
    const dash = s.lastIndexOf('-');
    const number = s.slice(dash + 1);
    return (
      dash > 0 &&
      ORACLE.projectKey(s.slice(0, dash)) &&
      lengthIn(number, 1, 18) &&
      chars(number).every(isDigit)
    );
  },
  /** Account and group IDs share one shape. */
  accountId: (s: string) =>
    lengthIn(s, 1, 128) &&
    chars(s).every((c, i) => isAlnum(c) || (i > 0 && (c === ':' || c === '_' || c === '-'))),
  spaceKey: (s: string) =>
    s.startsWith('~')
      ? lengthIn(s, 2, 129) &&
        chars(s.slice(1)).every((c) => isAlnum(c) || c === '_' || c === ':' || c === '-')
      : lengthIn(s, 1, 255) && chars(s).every(isAlnum),
};

const JIRA = `/ex/jira/${CLOUD_ID}`;
const CONFLUENCE = `/ex/confluence/${CLOUD_ID}`;

type Method = {
  readonly name: string;
  readonly accepts: (value: string) => boolean;
  readonly call: (g: SecurityGateway, value: string) => Promise<unknown>;
  /** Whether the one request sent for an accepted value carries it where it belongs. */
  readonly sent: (url: URL, body: unknown, value: string) => boolean;
  /** The parameter is an optional field, so `undefined` means "not given". */
  readonly optional?: true;
};

const atPath = (path: string) => (url: URL) => url.pathname === path;
const inQuery = (path: string, name: string) => (url: URL, _body: unknown, value: string) =>
  url.pathname === path && url.searchParams.getAll(name).join('|') === value;

const METHODS: readonly Method[] = [
  {
    name: 'jira.getIssue by ID',
    accepts: ORACLE.numericId,
    call: (g, v) => g.jira().getIssue({ issueId: v }, []),
    sent: (url, _b, v) => atPath(`${JIRA}/rest/api/3/issue/${v}`)(url),
  },
  {
    name: 'jira.getIssue by key',
    accepts: ORACLE.issueKey,
    call: (g, v) => g.jira().getIssue({ issueKey: v }, []),
    sent: (url, _b, v) => atPath(`${JIRA}/rest/api/3/issue/${v}`)(url),
  },
  {
    name: 'jira.visibleIssueIds',
    accepts: ORACLE.numericId,
    call: (g, v) => g.jira().visibleIssueIds([v]),
    sent: (url, body, v) =>
      url.pathname === `${JIRA}/rest/api/3/search/jql` &&
      (body as { jql?: unknown }).jql === `id in (${v})`,
  },
  {
    name: 'jira.getProject',
    accepts: (v) => ORACLE.numericId(v) || ORACLE.projectKey(v),
    call: (g, v) => g.jira().getProject(v),
    sent: (url, _b, v) => atPath(`${JIRA}/rest/api/3/project/${v}`)(url),
  },
  {
    name: 'jira.getIssueTypesForProject',
    accepts: ORACLE.numericId,
    call: (g, v) => g.jira().getIssueTypesForProject(v),
    sent: inQuery(`${JIRA}/rest/api/3/issuetype/project`, 'projectId'),
  },
  {
    name: 'jira.getMyPermissions (project)',
    accepts: ORACLE.numericId,
    call: (g, v) => g.jira().getMyPermissions({ projectId: v, permissions: ['BROWSE_PROJECTS'] }),
    sent: inQuery(`${JIRA}/rest/api/3/mypermissions`, 'projectId'),
    optional: true,
  },
  {
    name: 'jira.getMyPermissions (issue)',
    accepts: ORACLE.numericId,
    call: (g, v) => g.jira().getMyPermissions({ issueId: v, permissions: ['BROWSE_PROJECTS'] }),
    sent: inQuery(`${JIRA}/rest/api/3/mypermissions`, 'issueId'),
    optional: true,
  },
  {
    name: 'jira.getUsers',
    accepts: ORACLE.accountId,
    call: (g, v) => g.jira().getUsers([v]),
    sent: inQuery(`${JIRA}/rest/api/3/user`, 'accountId'),
  },
  {
    name: 'jira.getUserGroups',
    accepts: ORACLE.accountId,
    call: (g, v) => g.jira(g.call('IDENTITY_LOOKUP')).getUserGroups(v),
    sent: inQuery(`${JIRA}/rest/api/3/user/groups`, 'accountId'),
  },
  {
    name: 'jira.groupMembers',
    accepts: ORACLE.accountId,
    call: (g, v) => g.jira().groupMembers(v),
    sent: inQuery(`${JIRA}/rest/api/3/group/member`, 'groupId'),
  },
  {
    name: 'jira.upsertRemoteLink',
    accepts: ORACLE.numericId,
    call: (g, v) =>
      g.jira(g.call('WORK_ITEM_WRITE')).upsertRemoteLink(v, {
        globalId: 'procedureos:run=1',
        url: 'https://procedureos.example/runs/1',
        title: 'Run 1',
      }),
    sent: (url, _b, v) => atPath(`${JIRA}/rest/api/3/issue/${v}/remotelink`)(url),
  },
  {
    name: 'jira.setIssueProperty',
    accepts: ORACLE.numericId,
    call: (g, v) => g.jira(g.call('WORK_ITEM_WRITE')).setIssueProperty(v, 'procedureos', {}),
    sent: (url, _b, v) => atPath(`${JIRA}/rest/api/3/issue/${v}/properties/procedureos`)(url),
  },
  {
    name: 'jira.getIssueProperty',
    accepts: ORACLE.numericId,
    call: (g, v) => g.jira(g.call('WORK_ITEM_WRITE')).getIssueProperty(v, 'procedureos'),
    sent: (url, _b, v) => atPath(`${JIRA}/rest/api/3/issue/${v}/properties/procedureos`)(url),
  },
  {
    name: 'confluence.getPage',
    accepts: ORACLE.numericId,
    call: (g, v) => g.confluence().getPage(v, { body: 'none' }),
    sent: (url, _b, v) => atPath(`${CONFLUENCE}/wiki/api/v2/pages/${v}`)(url),
  },
  {
    name: 'confluence.getPageVersionMetadata',
    accepts: ORACLE.numericId,
    call: (g, v) => g.confluence(g.call('SOURCE_VERSION_METADATA')).getPageVersionMetadata(v),
    sent: (url, _b, v) => atPath(`${CONFLUENCE}/wiki/api/v2/pages/${v}`)(url),
  },
  {
    name: 'confluence.listPageVersions',
    accepts: ORACLE.numericId,
    call: (g, v) => g.confluence().listPageVersions(v),
    sent: (url, _b, v) => atPath(`${CONFLUENCE}/wiki/api/v2/pages/${v}/versions`)(url),
  },
  {
    name: 'confluence.getSpace',
    accepts: (v) => ORACLE.numericId(v) || ORACLE.spaceKey(v),
    call: (g, v) => g.confluence().getSpace(v),
    sent: (url, _b, v) =>
      ORACLE.numericId(v)
        ? url.pathname === `${CONFLUENCE}/wiki/api/v2/spaces/${v}`
        : inQuery(`${CONFLUENCE}/wiki/api/v2/spaces`, 'keys')(url, undefined, v),
  },
];

/** Valid values of every kind, so each method also sees other kinds' IDs. */
const SEEDS = [
  '10001',
  '0',
  '9'.repeat(20),
  'QA-1',
  'QA_2-10',
  'QA',
  'Q9',
  'acc-synthetic-0001',
  '557058:f58131cb-b67d-43c7-b30d-6b58d40bd077',
  '5b10ac8d82e05b22cc7d4ef5',
  'QS',
  'qs',
  '~acc:1',
  '~557058_x-y',
];

/** Edits that a valid ID must not survive: look-alikes, separators and URL syntax. */
const FRAGMENTS = [
  ...LOOKALIKES.digits,
  ...LOOKALIKES.letters,
  ...LOOKALIKES.separators,
  '0',
  '9',
  'A',
  'z',
  '-',
  '_',
  ':',
  '~',
  '.',
  '/',
  '\\',
  '..',
  '%2F',
  '%2e',
  '?',
  '#',
  '@',
  '&',
  '=',
  ';',
  ',',
  ' ',
  '\t',
  '\n',
  '\u0000',
  '"',
  "'",
  '\ud800',
];

const pick = <T>(random: () => number, items: readonly T[]): T =>
  items[intBetween(random, 0, items.length - 1)]!;

function mutate(random: () => number, value: string): string {
  const at = intBetween(random, 0, value.length);
  const kind = intBetween(random, 0, 2);
  if (kind === 0) return value.slice(0, at) + pick(random, FRAGMENTS) + value.slice(at);
  if (kind === 1) return value.slice(0, at) + pick(random, FRAGMENTS) + value.slice(at + 1);
  return value.slice(0, at) + value.slice(at + 1);
}

function candidates(seed: number): string[] {
  const random = seededRandom(seed);
  const out: string[] = [];
  for (let i = 0; i < RUNS_PER_METHOD; i += 1) {
    let value = pick(random, SEEDS);
    for (let edits = intBetween(random, 0, 2); edits > 0; edits -= 1) {
      value = mutate(random, value);
    }
    out.push(value);
  }
  return out;
}

/** Hand-picked hostile values, look-alikes of valid IDs among them. */
const HOSTILE = [
  '',
  ' ',
  ...LOOKALIKES.digits,
  ...LOOKALIKES.letters.map((letters) => `${letters}-1`),
  ...LOOKALIKES.separators.map((separator) => `QA${separator}1`),
  ...LOOKALIKES.separators.map((separator) => `10001${separator}`),
  '10001 ',
  ' 10001',
  '10001\n',
  '1'.repeat(21),
  `${'A'.repeat(256)}-1`,
  'QA-1'.toLowerCase(),
  '-QA-1',
  'QA--1',
  '..',
  '.',
  '../10001',
  '10001/..',
  '10001%2F..',
  '%2e%2e',
  '10001?expand=body',
  '10001#x',
  '10001;x',
  '~',
  `~${'a'.repeat(129)}`,
  'a'.repeat(129),
  ':acc',
  '-acc',
];

async function check(method: Method, value: string): Promise<string | null> {
  const g = securityGateway();
  const code = await codeOf(g, () => method.call(g, value));
  const calls = g.fake.calls;
  if (!method.accepts(value)) {
    return code === 'VALIDATION_FAILED' && calls.length === 0
      ? null
      : `${JSON.stringify(value)}: expected VALIDATION_FAILED without I/O, got ${code} after ${String(calls.length)} request(s)`;
  }
  const [only] = calls;
  if (code === 'VALIDATION_FAILED' || only === undefined || calls.length !== 1) {
    return `${JSON.stringify(value)}: expected one request, got ${code} after ${String(calls.length)}`;
  }
  const url = new URL(only.url);
  const body: unknown = only.init.body === undefined ? undefined : JSON.parse(only.init.body);
  return url.origin === 'https://api.atlassian.com' && method.sent(url, body, value)
    ? null
    : `${JSON.stringify(value)}: sent to ${url.pathname}${url.search}`;
}

describe('path and identifier parameters are ASCII-only (T15-033, S15-DR-019)', () => {
  it.each(METHODS.map((method, index) => [method.name, method, index] as const))(
    '%s: accepted exactly when the ASCII oracle accepts, else refused before any request',
    async (_name, method, index) => {
      const values = [...SEEDS, ...HOSTILE, ...candidates(0x7015 + index)];
      const failures: string[] = [];
      let accepted = 0;
      for (const value of values) {
        const failure = await check(method, value);
        if (failure !== null) failures.push(failure);
        if (method.accepts(value)) accepted += 1;
      }
      expect(failures.slice(0, 5)).toEqual([]);
      // Both branches must run for the property to mean anything.
      expect(accepted).toBeGreaterThan(0);
      expect(values.length - accepted).toBeGreaterThan(values.length / 4);
    },
  );

  it.each(METHODS.map((method) => [method.name, method] as const))(
    '%s: refuses Unicode look-alike digits and letters',
    async (_name, method) => {
      const lookalikes = [
        ...LOOKALIKES.digits,
        ...LOOKALIKES.letters,
        ...LOOKALIKES.letters.map((letters) => `${letters}-1`),
      ];
      for (const value of lookalikes) {
        expect({ value, accepted: method.accepts(value) }).toEqual({ value, accepted: false });
        expect(await check(method, value)).toBeNull();
      }
    },
  );

  it.each(METHODS.map((method) => [method.name, method] as const))(
    '%s: refuses values that are not strings',
    async (_name, method) => {
      const values: unknown[] = [
        10001,
        10001n,
        null,
        undefined,
        {},
        ['10001'],
        { toString: () => '10001' },
        Object('10001'),
      ];
      for (const value of values) {
        if (value === undefined && method.optional === true) continue;
        const g = securityGateway();
        expect(await codeOf(g, () => method.call(g, value as string))).toBe('VALIDATION_FAILED');
        expect(g.fake.calls).toEqual([]);
      }
    },
  );
});
