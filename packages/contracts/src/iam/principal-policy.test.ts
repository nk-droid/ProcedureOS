import { describe, expect, it } from 'vitest';
import { OPERATION_NAME_PATTERN } from '../envelopes.js';
import { PRINCIPAL_TYPES } from '../context.js';
import { CONTROLLED_PERMISSIONS } from './permissions.js';
import {
  ATLASSIAN_OPERATION_CLASSES,
  AppPrincipalReason,
  CONTINUATIONS,
  PRINCIPAL_POLICY,
} from './principal-policy.js';

describe('AppPrincipalReason', () => {
  it('matches the S00 §19.3 ratified list', () => {
    expect(AppPrincipalReason.options).toEqual([
      'LIFECYCLE',
      'PRODUCT_TRIGGER',
      'SCHEDULED_RECONCILIATION',
      'BACKGROUND_CONTEXT_REFRESH',
      'CONFIGURED_AUTOMATION',
      'SOURCE_CHANGE_PROCESSING',
    ]);
  });

  it('rejects the retired SCHEDULED_TRIGGER spelling', () => {
    expect(AppPrincipalReason.safeParse('SCHEDULED_TRIGGER').success).toBe(false);
  });
});

describe('PRINCIPAL_POLICY (S03-DR-067, design §6.2)', () => {
  it('has a rule for every operation class and principal type', () => {
    expect(Object.keys(PRINCIPAL_POLICY)).toEqual([...ATLASSIAN_OPERATION_CLASSES]);
    for (const row of Object.values(PRINCIPAL_POLICY)) {
      expect(Object.keys(row).sort()).toEqual([...PRINCIPAL_TYPES].sort());
    }
  });

  it('lets only users make controlled decisions; jobs only continue them', () => {
    expect(PRINCIPAL_POLICY.CONTROLLED_COMMAND).toEqual({
      USER: 'IF_AUTHORIZED',
      AGENT_ON_BEHALF_OF_USER: 'DENIED',
      APP: 'DENIED',
      SYSTEM_JOB: 'CONTINUATIONS_ONLY',
    });
  });

  it('keeps imports and interactive reads in user context', () => {
    expect(PRINCIPAL_POLICY.IMPORT_SOURCE.USER).toBe('AS_USER');
    expect(PRINCIPAL_POLICY.IMPORT_SOURCE.AGENT_ON_BEHALF_OF_USER).toBe('DENIED');
    expect(PRINCIPAL_POLICY.READ_CONTENT_FOR_DISPLAY.APP).toBe('DENIED');
    expect(PRINCIPAL_POLICY.JIRA_ISSUE_CREATE_LINK.AGENT_ON_BEHALF_OF_USER).toBe('DRAFT_ONLY');
  });
});

describe('CONTINUATIONS', () => {
  it('continues controlled decisions only, with command-shaped names', () => {
    for (const c of CONTINUATIONS) {
      expect(CONTROLLED_PERMISSIONS).toContain(c.permission);
      expect(c.command).toMatch(OPERATION_NAME_PATTERN);
    }
    expect(new Set(CONTINUATIONS.map((c) => c.command)).size).toBe(CONTINUATIONS.length);
  });
});
