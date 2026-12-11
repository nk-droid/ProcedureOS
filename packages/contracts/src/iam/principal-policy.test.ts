import { describe, expect, it } from 'vitest';
import { OPERATION_NAME_PATTERN } from '../envelopes.js';
import { PRINCIPAL_TYPES } from '../context.js';
import { CONTROLLED_PERMISSIONS } from './permissions.js';
import {
  ATLASSIAN_CALL_MODES,
  ATLASSIAN_OPERATION_CLASSES,
  AppPrincipalReason,
  CONTINUATIONS,
  PRINCIPAL_POLICY,
  PrincipalPolicyDeniedError,
  assertAllowed,
  principalPolicyAllowance,
} from './principal-policy.js';
import type {
  AtlassianCallMode,
  AtlassianOperationClass,
  PrincipalPolicyAllowance,
  PrincipalPolicyRow,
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

type Type = keyof PrincipalPolicyRow;
type Terms = Pick<PrincipalPolicyAllowance, 'requires' | 'restriction'>;
type Cell = Partial<Record<AtlassianCallMode, Terms>>;

/** What `assertAllowed` answers for each principal type and mode of an operation class. */
function rowOf(operationClass: AtlassianOperationClass): Record<Type, Cell> {
  const cell = (type: Type): Cell => {
    const allowed: Cell = {};
    for (const mode of ATLASSIAN_CALL_MODES) {
      try {
        const { requires, restriction } = assertAllowed(type, operationClass, mode);
        allowed[mode] = { requires, restriction };
      } catch (error) {
        if (!(error instanceof PrincipalPolicyDeniedError)) throw error;
      }
    }
    return allowed;
  };
  return {
    USER: cell('USER'),
    AGENT_ON_BEHALF_OF_USER: cell('AGENT_ON_BEHALF_OF_USER'),
    APP: cell('APP'),
    SYSTEM_JOB: cell('SYSTEM_JOB'),
  };
}

const FREE: Terms = { requires: [], restriction: 'NONE' };
const WITH_GRANT: Terms = { requires: ['APP_CONTEXT_GRANT'], restriction: 'NONE' };

describe('assertAllowed (S03 design §6.2, S15 gateway)', () => {
  it('READ_CONTENT_FOR_DISPLAY: users and agents as the user; never the app (S03-AC-021)', () => {
    expect(rowOf('READ_CONTENT_FOR_DISPLAY')).toEqual({
      USER: { USER: FREE },
      AGENT_ON_BEHALF_OF_USER: { USER: FREE },
      APP: {},
      SYSTEM_JOB: {},
    });
  });

  it('IMPORT_SOURCE: users only, as the user', () => {
    expect(rowOf('IMPORT_SOURCE')).toEqual({
      USER: { USER: FREE },
      AGENT_ON_BEHALF_OF_USER: {},
      APP: {},
      SYSTEM_JOB: {},
    });
  });

  it('DETECT_SOURCE_VERSION_METADATA: the app, version metadata only (S03-AC-021)', () => {
    const metadata: Terms = { requires: [], restriction: 'VERSION_METADATA_ONLY' };
    expect(rowOf('DETECT_SOURCE_VERSION_METADATA')).toEqual({
      USER: {},
      AGENT_ON_BEHALF_OF_USER: {},
      APP: { APP: metadata },
      SYSTEM_JOB: { APP: metadata },
    });
  });

  it('CONTEXT_RESOLUTION_INTERACTIVE: users and agents as the user', () => {
    expect(rowOf('CONTEXT_RESOLUTION_INTERACTIVE')).toEqual({
      USER: { USER: FREE },
      AGENT_ON_BEHALF_OF_USER: { USER: FREE },
      APP: {},
      SYSTEM_JOB: {},
    });
  });

  it('CONTEXT_REFRESH_BACKGROUND: the app, with an app-context grant', () => {
    expect(rowOf('CONTEXT_REFRESH_BACKGROUND')).toEqual({
      USER: {},
      AGENT_ON_BEHALF_OF_USER: {},
      APP: { APP: WITH_GRANT },
      SYSTEM_JOB: { APP: WITH_GRANT },
    });
  });

  it('JIRA_ISSUE_CREATE_LINK: users as themselves or the app with a grant; agents draft', () => {
    expect(rowOf('JIRA_ISSUE_CREATE_LINK')).toEqual({
      USER: { USER: FREE, APP: WITH_GRANT },
      AGENT_ON_BEHALF_OF_USER: {},
      APP: { APP: WITH_GRANT },
      SYSTEM_JOB: { APP: WITH_GRANT },
    });
  });

  it('IDENTITY_LOOKUP: users and agents as the user; the app for identity metadata', () => {
    expect(rowOf('IDENTITY_LOOKUP')).toEqual({
      USER: { USER: FREE },
      AGENT_ON_BEHALF_OF_USER: { USER: FREE },
      APP: { APP: { requires: [], restriction: 'IDENTITY_METADATA_ONLY' } },
      SYSTEM_JOB: { APP: FREE },
    });
  });

  it('CONTROLLED_COMMAND: authorized users; jobs only as continuations', () => {
    expect(rowOf('CONTROLLED_COMMAND')).toEqual({
      USER: { USER: { requires: ['AUTHORIZED'], restriction: 'NONE' } },
      AGENT_ON_BEHALF_OF_USER: {},
      APP: {},
      SYSTEM_JOB: { APP: { requires: ['CONTINUATION'], restriction: 'NONE' } },
    });
  });

  it('echoes the rule and mode, and allows nothing the table denies', () => {
    const allowedDenials: string[] = [];
    for (const operationClass of ATLASSIAN_OPERATION_CLASSES) {
      for (const [type, rule] of Object.entries(PRINCIPAL_POLICY[operationClass])) {
        for (const mode of ATLASSIAN_CALL_MODES) {
          const allowance = principalPolicyAllowance(type as Type, operationClass, mode);
          expect(allowance?.rule ?? rule).toBe(rule);
          expect(allowance?.mode ?? mode).toBe(mode);
          if (allowance !== null && (rule === 'DENIED' || rule === 'DRAFT_ONLY')) {
            allowedDenials.push(`${type} ${operationClass} ${mode}`);
          }
        }
      }
    }
    expect(allowedDenials).toEqual([]);
  });

  it('names the refused combination', () => {
    expect(() => assertAllowed('APP', 'READ_CONTENT_FOR_DISPLAY', 'APP')).toThrow(
      expect.objectContaining({
        name: 'PrincipalPolicyDeniedError',
        principalType: 'APP',
        operationClass: 'READ_CONTENT_FOR_DISPLAY',
        mode: 'APP',
      }),
    );
  });

  it('denies values outside the table', () => {
    const anyValue = (value: string) => value as never;
    expect(principalPolicyAllowance(anyValue('ROBOT'), 'IDENTITY_LOOKUP', 'USER')).toBeNull();
    expect(principalPolicyAllowance('USER', anyValue('toString'), 'USER')).toBeNull();
    expect(principalPolicyAllowance('USER', 'IDENTITY_LOOKUP', anyValue('SANDBOX'))).toBeNull();
  });
});
