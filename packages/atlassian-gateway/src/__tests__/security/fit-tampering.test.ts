import { describe, expect, it } from 'vitest';
import { intBetween, seededRandom } from '../../../test/support/prng.js';
import {
  CLOUD_ID,
  LOOKALIKES,
  SYSTEM_TOKEN,
  USER_TOKEN,
  codeOf,
  reply,
  securityGateway,
} from '../../../test/support/security.js';
import { jql } from '../../jql/builder.js';
import { OTHER_TENANT, PRINCIPALS, TENANT, contextFor } from '../../testing/context.js';
import { issueJson } from '../../testing/fixtures/jira.js';

/**
 * T15-033, S15-DR-018, NFR-SEC-007: the site a request reaches comes only from the verified FIT's
 * `cloudId`, and a tampered one cannot move it. Whatever `cloudId` the context carries, the request
 * either goes to `https://api.atlassian.com/ex/{product}/{cloudId}/…` with the ID as exactly one
 * path segment, or is refused (`HOST_NOT_ALLOWED`, `INTERNAL_ERROR`) before any request; and
 * tokens delivered for one site or tenant are never sent for another.
 *
 * The rest of FIT tampering (signature, algorithm confusion, issuer, audience, environment,
 * lifetime, claims, unknown installations) is the control plane's: see
 * `apps/control-plane/src/kernel/fit/verify-fit.test.ts` and `context-builder.test.ts`.
 */

const RUNS = 1_000;

const issuesQuery = () => jql.query(jql.eq('project', jql.number('10000')));

/** The ASCII shape a cloud ID may take; anything else must never reach `fetch`. */
const isCloudIdShape = (value: string): boolean =>
  value.length >= 1 &&
  value.length <= 64 &&
  Array.from(value).every(
    (c) =>
      c.length === 1 &&
      ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c === '-'),
  );

const HOSTILE_CLOUD_IDS = [
  '',
  'evil.example',
  'evil.example/x',
  '../jira/other',
  '..',
  'a/b',
  'a\\b',
  'a?b=c',
  'a#b',
  'a@evil.example',
  'user:pw@evil.example',
  'a:8443',
  'a%2Fb',
  'a%2e%2e',
  'a b',
  'a\r\nHost: evil.example',
  'a\u0000',
  '//evil.example',
  'https://evil.example',
  'x'.repeat(65),
  ...LOOKALIKES.digits,
  ...LOOKALIKES.letters,
  ...LOOKALIKES.separators.map((separator) => `cloud${separator}1`),
];

const PIECES = [
  'a',
  'Z',
  '7',
  '-',
  'cloud',
  'evil.example',
  '.',
  '/',
  '\\',
  '@',
  ':',
  '?',
  '#',
  '%2F',
  '%',
  ' ',
  '..',
  '\n',
  ...LOOKALIKES.digits,
  ...LOOKALIKES.separators,
];

function randomCloudId(random: () => number): string {
  let value = '';
  for (let n = intBetween(random, 1, 6); n > 0; n -= 1) {
    value += PIECES[intBetween(random, 0, PIECES.length - 1)]!;
  }
  return value;
}

describe('a tampered cloudId cannot change the host (T15-033)', () => {
  it('either reaches only api.atlassian.com with the ID as one segment, or sends nothing', async () => {
    const random = seededRandom(0xc10d);
    const cloudIds = [
      CLOUD_ID,
      'a1b2c3d4-0000-4000-8000-123456789abc',
      ...HOSTILE_CLOUD_IDS,
      ...Array.from({ length: RUNS }, () => randomCloudId(random)),
    ];
    const failures: string[] = [];
    let sent = 0;
    for (const cloudId of cloudIds) {
      // The worst case: tokens were delivered for the tampered ID as well.
      const g = securityGateway({
        replies: [reply(200, issueJson('10001'))],
        tokenCloudId: cloudId,
      });
      const ctx = contextFor(PRINCIPALS.USER, { cloudId });
      const code = await codeOf(g, () =>
        g.jira(g.call('DISPLAY_READ', 'USER', ctx)).getIssue({ issueId: '10001' }, []),
      );
      const [only] = g.urls();
      if (!isCloudIdShape(cloudId)) {
        if (code !== 'INTERNAL_ERROR' || only !== undefined) {
          failures.push(
            `${JSON.stringify(cloudId)}: ${code}, ${String(g.urls().length)} request(s)`,
          );
        }
        continue;
      }
      sent += 1;
      const segments = only?.pathname.split('/') ?? [];
      if (
        code !== 'OK' ||
        g.urls().length !== 1 ||
        only?.origin !== 'https://api.atlassian.com' ||
        only.username !== '' ||
        only.port !== '' ||
        segments[1] !== 'ex' ||
        segments[2] !== 'jira' ||
        segments[3] !== cloudId ||
        only.pathname !== `/ex/jira/${cloudId}/rest/api/3/issue/10001`
      ) {
        failures.push(`${JSON.stringify(cloudId)}: ${code}, sent to ${only?.href ?? 'nothing'}`);
      }
    }
    expect(failures.slice(0, 5)).toEqual([]);
    expect(sent).toBeGreaterThan(2);
  });

  it('confines a Confluence call the same way', async () => {
    for (const cloudId of HOSTILE_CLOUD_IDS) {
      const g = securityGateway({ tokenCloudId: cloudId });
      const ctx = contextFor(PRINCIPALS.USER, { cloudId });
      const code = await codeOf(g, () =>
        g.confluence(g.call('DISPLAY_READ', 'USER', ctx)).getPage('163842', { body: 'none' }),
      );
      expect([cloudId, code, g.urls().length]).toEqual([cloudId, 'INTERNAL_ERROR', 0]);
    }
  });
});

describe('tokens stay with the site and tenant they were delivered for (T15-033)', () => {
  it('a user call for another site finds no user token and sends nothing', async () => {
    const g = securityGateway({ tokenCloudId: CLOUD_ID });
    const ctx = contextFor(PRINCIPALS.USER, { cloudId: 'cloud-2' });
    const code = await codeOf(g, () =>
      g.jira(g.call('DISPLAY_READ', 'USER', ctx)).getIssue({ issueId: '10001' }, []),
    );
    expect(code).toBe('UNAUTHENTICATED');
    expect(g.fake.calls).toEqual([]);
  });

  it('an app call for another site finds neither the request token nor a lease', async () => {
    const g = securityGateway({ tokenCloudId: CLOUD_ID });
    const job = contextFor(PRINCIPALS.SYSTEM_JOB);
    g.leases.grant({
      tenantId: TENANT,
      cloudId: CLOUD_ID,
      value: SYSTEM_TOKEN,
      receivedAt: g.time.now(),
    });
    const elsewhere = { ...job, cloudId: 'cloud-2' };
    const code = await codeOf(g, () =>
      g
        .jira(g.call('LINK_METADATA_SYNC', 'APP', elsewhere))
        .searchJql({ jql: issuesQuery(), fields: [] }),
    );
    expect(code).not.toBe('OK');
    expect(g.fake.calls).toEqual([]);
  });

  it('a lease serves only its own tenant, even on the same site', async () => {
    const g = securityGateway({ tokenCloudId: 'cloud-9' });
    g.leases.grant({
      tenantId: TENANT,
      cloudId: CLOUD_ID,
      value: SYSTEM_TOKEN,
      receivedAt: g.time.now(),
    });
    const other = contextFor(PRINCIPALS.SYSTEM_JOB, { tenantId: OTHER_TENANT });
    const code = await codeOf(g, () =>
      g
        .jira(g.call('LINK_METADATA_SYNC', 'APP', other))
        .searchJql({ jql: issuesQuery(), fields: [] }),
    );
    expect(code).not.toBe('OK');
    expect(g.fake.calls).toEqual([]);
    // The owning tenant still gets it.
    const owner = contextFor(PRINCIPALS.SYSTEM_JOB);
    await codeOf(g, () =>
      g
        .jira(g.call('LINK_METADATA_SYNC', 'APP', owner))
        .searchJql({ jql: issuesQuery(), fields: [] }),
    );
    expect(g.fake.bearers()).toEqual([`Bearer ${SYSTEM_TOKEN}`]);
  });

  it('a user call never borrows the system token or a lease', async () => {
    const g = securityGateway({ tokenCloudId: 'cloud-9' });
    g.leases.grant({
      tenantId: TENANT,
      cloudId: CLOUD_ID,
      value: SYSTEM_TOKEN,
      receivedAt: g.time.now(),
    });
    const code = await codeOf(g, () => g.jira().getIssue({ issueId: '10001' }, []));
    expect(code).toBe('UNAUTHENTICATED');
    expect(g.fake.bearers()).not.toContain(`Bearer ${SYSTEM_TOKEN}`);
    expect(g.fake.bearers()).not.toContain(`Bearer ${USER_TOKEN}`);
  });
});
