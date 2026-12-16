import type { CanonicalKey } from '@procedureos/contracts';
import { trustedContext } from '@procedureos/kernel/testing';
import { describe, expect, it } from 'vitest';
import { FakeJira } from '../../__tests__/fakes/fake-jira.js';
import type { JiraRegisterPort } from '../../ports/jira-register.port.js';
import { JiraViewerAccess } from './viewer-access.js';

/** T05-030: the viewer re-check fails closed (design §5.8). */
const user = trustedContext({ principal: { type: 'USER', accountId: 'a-1' } });
const app = trustedContext({ principal: { type: 'APP', reason: 'LIFECYCLE' } });
const SOURCES = [{ sourceKey: 'qualityFindingRegister', projectIds: ['10001'] }];
const keys = (...k: string[]) => k as CanonicalKey[];

describe('JiraViewerAccess', () => {
  it('needs Browse on every bound project; an app principal never sees a source', async () => {
    const jira = new FakeJira({ browse: { '10001': true, '10002': false } });
    const access = new JiraViewerAccess(jira);
    expect(await access.sources(user, SOURCES)).toEqual({ qualityFindingRegister: 'VISIBLE' });
    expect(
      await access.sources(user, [{ sourceKey: 'two', projectIds: ['10001', '10002'] }]),
    ).toEqual({ two: 'HIDDEN' });
    expect(await access.sources(app, SOURCES)).toEqual({ qualityFindingRegister: 'HIDDEN' });
  });

  it('reports a failed check as UNAVAILABLE and hides what it cannot read', async () => {
    const fail = () => Promise.reject(new Error('gateway down'));
    const down: JiraRegisterPort = {
      search: fail,
      myPermissions: fail,
      issueSecuritySchemes: fail,
      fieldMetadata: fail,
      readIssues: fail,
    };
    const access = new JiraViewerAccess(down);
    expect(await access.sources(user, SOURCES)).toEqual({ qualityFindingRegister: 'UNAVAILABLE' });
    expect(await access.objects(user, keys('jira:issue:7', 'confluence:page:9'))).toEqual({
      'jira:issue:7': { visibility: 'UNAVAILABLE' },
      'confluence:page:9': { visibility: 'HIDDEN' },
    });
    expect(await new JiraViewerAccess(new FakeJira()).objects(user, keys('jira:issue:8'))).toEqual({
      'jira:issue:8': { visibility: 'HIDDEN' },
    });
  });
});
