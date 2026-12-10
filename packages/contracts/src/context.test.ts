import { describe, expect, expectTypeOf, it } from 'vitest';
import { ENVIRONMENTS, PRINCIPAL_TYPES, SURFACES } from './context.js';
import type { Principal, TrustedContext, UnboundContext } from './context.js';

describe('context vocabulary', () => {
  it('matches S00 §7.3', () => {
    expect(SURFACES).toEqual([
      'UI_GLOBAL_PAGE',
      'UI_PROJECT_PAGE',
      'UI_ISSUE_PANEL',
      'UI_MACRO',
      'UI_ADMIN',
      'ROVO_ACTION',
      'MCP_TOOL',
      'PRODUCT_TRIGGER',
      'LIFECYCLE',
      'SCHEDULED',
      'WORKER',
    ]);
    expect(ENVIRONMENTS).toEqual(['development', 'staging', 'production']);
    expect(PRINCIPAL_TYPES).toEqual(['USER', 'AGENT_ON_BEHALF_OF_USER', 'APP', 'SYSTEM_JOB']);
  });
});

describe('context types', () => {
  it('discriminates principals by type', () => {
    expectTypeOf<Extract<Principal, { type: 'APP' }>['reason']>().toEqualTypeOf<
      | 'LIFECYCLE'
      | 'PRODUCT_TRIGGER'
      | 'SCHEDULED_RECONCILIATION'
      | 'BACKGROUND_CONTEXT_REFRESH'
      | 'CONFIGURED_AUTOMATION'
      | 'SOURCE_CHANGE_PROCESSING'
    >();
    expectTypeOf<Extract<Principal, { type: 'AGENT_ON_BEHALF_OF_USER' }>['agent']>().toEqualTypeOf<
      'ROVO' | 'MCP'
    >();
  });

  it('keeps tenantId off the unbound lifecycle context', () => {
    expectTypeOf<UnboundContext>().not.toHaveProperty('tenantId');
    expectTypeOf<UnboundContext['surface']>().toEqualTypeOf<'LIFECYCLE'>();
    expectTypeOf<TrustedContext['tenantId']>().toEqualTypeOf<`tnt_${string}`>();
  });

  it('rejects untyped instants and ids', () => {
    expectTypeOf<string>().not.toExtend<TrustedContext['receivedAt']>();
    expectTypeOf<string>().not.toExtend<TrustedContext['correlationId']>();
  });
});
