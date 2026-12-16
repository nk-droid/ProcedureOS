import type { ContextSnapshot, FactState, MappingResolutionState } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { contextBlockingError } from './blocking.js';
import { interactivePrincipal } from './principal-policy.js';

/** T05-019: `contextBlockingError` (S05-DR-146) and the interactive principal policy (DR-120). */
const snapshot = (state: FactState, scope: MappingResolutionState = 'RESOLVED') =>
  ({
    state,
    scope: {
      resolution: {
        dimensions: [
          {
            dimension: 'supplierSite',
            state: scope,
            canonicalId: null,
            mappingIds: [],
            mappingVersions: [],
          },
        ],
        resolved: scope === 'RESOLVED',
      },
    },
  }) as unknown as ContextSnapshot;

describe('contextBlockingError', () => {
  it.each([
    ['known', 'RESOLVED', null],
    ['unknown', 'RESOLVED', 'CONTEXT_INCOMPLETE'],
    ['stale', 'RESOLVED', 'CONTEXT_STALE'],
    ['conflict', 'RESOLVED', 'CONTEXT_CONFLICT'],
    ['unknown', 'AMBIGUOUS', 'SCOPE_AMBIGUOUS'],
    ['unknown', 'CONFLICT', 'SCOPE_AMBIGUOUS'],
    ['unknown', 'UNMAPPED', 'CONTEXT_INCOMPLETE'],
  ] as const)('%s with scope %s → %s', (state, scope, code) => {
    expect(contextBlockingError(snapshot(state, scope))?.code ?? null).toBe(code);
  });
});

describe('interactivePrincipal', () => {
  it('maps users and agents on their behalf to INVOKING_USER, or SANDBOX_USER', () => {
    expect(interactivePrincipal({ type: 'USER', accountId: 'a-1' }, false)).toEqual({
      ok: true,
      principal: { accessContext: 'INVOKING_USER', principalKind: 'USER', principalRef: 'a-1' },
    });
    const agent = interactivePrincipal(
      { type: 'AGENT_ON_BEHALF_OF_USER', accountId: 'a-2', agent: 'ROVO', toolKey: 'tool' },
      true,
    );
    expect(agent).toEqual({
      ok: true,
      principal: {
        accessContext: 'SANDBOX_USER',
        principalKind: 'AGENT_ON_BEHALF_OF_USER',
        principalRef: 'a-2',
      },
    });
  });

  it('rejects APP and SYSTEM_JOB principals', () => {
    expect(interactivePrincipal({ type: 'APP', reason: 'PRODUCT_TRIGGER' }, false)).toEqual({
      ok: false,
      detail: 'PRINCIPAL_NOT_PERMITTED',
    });
    expect(interactivePrincipal({ type: 'SYSTEM_JOB', jobKey: 'ctx-refresh' }, false).ok).toBe(
      false,
    );
  });
});
