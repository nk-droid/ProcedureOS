/**
 * @procedureos/atlassian-gateway/testing — test kit for IF-10 consumers (S15 design §2.1, T15-011):
 * a fake transport with programmable faults and a synthetic site to replay.
 * Never imported by production code (`R-DEP-09c`).
 */
export * from './context.js';
export * from './manual-time.js';
export * from './responses.js';
export * from './fake-transport.js';
export * from './recorded-fixtures.js';
export * as jiraFixtures from './fixtures/jira.js';
export * as confluenceFixtures from './fixtures/confluence.js';
