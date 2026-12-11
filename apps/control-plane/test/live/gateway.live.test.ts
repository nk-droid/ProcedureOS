import { createForgeRemoteTransport, systemScheduler } from '@procedureos/atlassian-gateway';
import type { RequestTokenSource } from '@procedureos/atlassian-gateway';
import {
  GATEWAY_CONTRACT_CASES,
  contextFor,
  runGatewayContractCase,
} from '@procedureos/atlassian-gateway/testing';
import type {
  GatewayContractSubjects,
  GatewayContractTarget,
} from '@procedureos/atlassian-gateway/testing';
import { SystemClock } from '@procedureos/kernel';
import { describe, expect, it } from 'vitest';
import { composeAtlassianTokens } from '../../src/composition/atlassian.js';

/**
 * IF-10 live check (T15-011, architecture §14): the gateway contract suite over the real Forge
 * Remote transport against an Atlassian dev site. Skipped unless `POS_LIVE=1`; with it set, a
 * missing setting fails the run rather than skipping it. After a build:
 *
 *   POS_LIVE=1 pnpm --filter @procedureos/control-plane test:live -- gateway
 *
 * Settings come from the environment only; no site data or URL is committed.
 * - `POS_LIVE_ATLASSIAN_CLOUD_ID`: the dev site's cloud ID.
 * - `POS_LIVE_ATLASSIAN_USER_TOKEN`: a bearer token for `api.atlassian.com/ex/{product}/{cloudId}`
 *   acting as the user (a Forge Remote user token, or an OAuth 2.0 (3LO) token).
 * - `POS_LIVE_ATLASSIAN_ACCOUNT_ID`: that user's account ID.
 * - `POS_LIVE_JIRA_ISSUE_ID`, `POS_LIVE_JIRA_ISSUE_KEY`: an issue the user can see, in a project
 *   holding at least one more issue.
 * - `POS_LIVE_CONFLUENCE_PAGE_ID`, `POS_LIVE_CONFLUENCE_SPACE_KEY`: a current page the user can
 *   read, and its space.
 * Optional:
 * - `POS_LIVE_ATLASSIAN_SYSTEM_TOKEN`: the app's system token; enables the app-mode case.
 * - `POS_LIVE_JIRA_MISSING_ISSUE_ID`, `POS_LIVE_CONFLUENCE_MISSING_PAGE_ID`: IDs that do not exist.
 * - `POS_LIVE_JIRA_GROUP_QUERY`: group search text (default: empty).
 *
 * Fault cases need a programmable transport and are skipped here, so nothing writes to the site.
 */
const LIVE = process.env['POS_LIVE'] === '1';

const REQUIRED = [
  'POS_LIVE_ATLASSIAN_CLOUD_ID',
  'POS_LIVE_ATLASSIAN_USER_TOKEN',
  'POS_LIVE_ATLASSIAN_ACCOUNT_ID',
  'POS_LIVE_JIRA_ISSUE_ID',
  'POS_LIVE_JIRA_ISSUE_KEY',
  'POS_LIVE_CONFLUENCE_PAGE_ID',
  'POS_LIVE_CONFLUENCE_SPACE_KEY',
] as const;

type LiveSettings = {
  readonly cloudId: string;
  readonly userToken: string;
  readonly systemToken: string | null;
  readonly accountId: string;
  readonly subjects: GatewayContractSubjects;
};

function liveSettings(env: NodeJS.ProcessEnv): LiveSettings {
  const missing = REQUIRED.filter((name) => (env[name] ?? '') === '');
  if (missing.length > 0) {
    throw new Error(`POS_LIVE=1 but these settings are missing: ${missing.join(', ')}`);
  }
  const value = (name: (typeof REQUIRED)[number]): string => env[name] ?? '';
  const optional = (name: string, fallback: string): string => {
    const set = env[name] ?? '';
    return set === '' ? fallback : set;
  };
  const systemToken = env['POS_LIVE_ATLASSIAN_SYSTEM_TOKEN'] ?? '';
  return {
    cloudId: value('POS_LIVE_ATLASSIAN_CLOUD_ID'),
    userToken: value('POS_LIVE_ATLASSIAN_USER_TOKEN'),
    systemToken: systemToken === '' ? null : systemToken,
    accountId: value('POS_LIVE_ATLASSIAN_ACCOUNT_ID'),
    subjects: {
      jira: {
        issueId: value('POS_LIVE_JIRA_ISSUE_ID'),
        issueKey: value('POS_LIVE_JIRA_ISSUE_KEY'),
        missingIssueId: optional('POS_LIVE_JIRA_MISSING_ISSUE_ID', '99999999999'),
        accountId: value('POS_LIVE_ATLASSIAN_ACCOUNT_ID'),
        groupQuery: optional('POS_LIVE_JIRA_GROUP_QUERY', ''),
      },
      confluence: {
        pageId: value('POS_LIVE_CONFLUENCE_PAGE_ID'),
        spaceKey: value('POS_LIVE_CONFLUENCE_SPACE_KEY'),
        missingPageId: optional('POS_LIVE_CONFLUENCE_MISSING_PAGE_ID', '99999999999'),
      },
    },
  };
}

/** A target over the production token wiring: each call runs in a request token scope. */
function liveTarget(settings: LiveSettings): GatewayContractTarget {
  const clock = new SystemClock();
  // Live calls supply their own token source below rather than dispatching inbound requests,
  // so the kernel vault reader is never consulted.
  const tokens = composeAtlassianTokens({ clock, read: () => null });
  const transport = createForgeRemoteTransport({
    fetch: (url, init) => fetch(url, init),
    tokens: tokens.provider,
    clock,
  });
  const source: RequestTokenSource = {
    cloudId: settings.cloudId,
    receivedAt: clock.now(),
    read: (as) => (as === 'USER' ? settings.userToken : settings.systemToken),
  };
  return {
    transport,
    context: contextFor(
      { type: 'USER', accountId: settings.accountId },
      { cloudId: settings.cloudId, receivedAt: clock.now() },
    ),
    subjects: settings.subjects,
    clock,
    scheduler: systemScheduler,
    within: (call) => tokens.scope.run(source, call),
    appMode: settings.systemToken !== null,
  };
}

describe.skipIf(!LIVE)('IF-10 gateway contract on a live site (T15-011)', () => {
  const settings = LIVE ? liveSettings(process.env) : null;

  for (const kase of GATEWAY_CONTRACT_CASES) {
    // Faults need a programmable transport; app mode needs a system token.
    const unmet = kase.requires.filter((need) =>
      need === 'FAULTS' ? true : settings?.systemToken === null,
    );
    it.skipIf(settings === null || unmet.length > 0)(`${kase.id}: ${kase.title}`, async () => {
      if (settings === null) return;
      const result = await runGatewayContractCase(kase, () => liveTarget(settings));
      if (result.error instanceof Error) throw result.error;
      expect(result).toMatchObject({ status: 'PASSED' });
    });
  }
});
