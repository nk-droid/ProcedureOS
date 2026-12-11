import { describe, expect, it } from 'vitest';
import { parseJiraTimestamp, zJiraUser } from './schemas.js';

describe('parseJiraTimestamp', () => {
  it('normalizes Jira offsets and fractions to a UTC Instant', () => {
    expect(
      [
        '2026-12-10T12:00:00.000+0000',
        '2026-12-10T13:30:00.000+0130',
        '2026-12-10T07:00:00.5-05:00',
        '2026-12-10T12:00:00Z',
        '2026-12-10T12:00:00.123456+0000',
      ].map(parseJiraTimestamp),
    ).toEqual([
      '2026-12-10T12:00:00.000Z',
      '2026-12-10T12:00:00.000Z',
      '2026-12-10T12:00:00.500Z',
      '2026-12-10T12:00:00.000Z',
      '2026-12-10T12:00:00.123Z',
    ]);
  });

  it('rejects anything else', () => {
    expect(
      [
        '',
        'yesterday',
        '2026-12-10',
        '2026-12-10 12:00:00+0000',
        '2026-13-40T99:00:00.000+0000',
      ].map(parseJiraTimestamp),
    ).toEqual([null, null, null, null, null]);
  });
});

describe('zJiraUser', () => {
  it('keeps the used fields and maps unknown account types to unknown', () => {
    const parsed = [
      { accountId: '557058:a', accountType: 'atlassian', active: true, displayName: 'Ana' },
      { accountId: 'b', accountType: 'robot', active: false, emailAddress: 'dropped' },
      { accountId: 'c', active: true },
    ].map((user) => zJiraUser.parse(user));
    expect(parsed).toEqual([
      { accountId: '557058:a', accountType: 'atlassian', active: true, displayName: 'Ana' },
      { accountId: 'b', accountType: 'unknown', active: false },
      { accountId: 'c', accountType: 'unknown', active: true },
    ]);
  });

  it('requires an account ID and the active flag', () => {
    expect(zJiraUser.safeParse({ accountId: 'a' }).success).toBe(false);
    expect(zJiraUser.safeParse({ accountId: 'a b', active: true }).success).toBe(false);
  });
});
