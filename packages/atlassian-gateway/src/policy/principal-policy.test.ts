import { describe, expect, it, vi } from 'vitest';
import { PRINCIPAL_POLICY, PRINCIPAL_TYPES } from '@procedureos/contracts';
import type {
  AtlassianOperationClass,
  PrincipalPolicyRule,
  PrincipalType,
} from '@procedureos/contracts';
import { PRINCIPALS, contextFor } from '../../test/support/context.js';
import type { GatewayCall } from '../call.js';
import { GatewayError } from '../errors/gateway-error.js';
import type { PolicyViolationSignal } from '../hooks.js';
import { authorizeCall, enforcePolicy } from './enforce.js';
import { GATEWAY_MODES, GATEWAY_OPERATION_CLASSES } from './operation-class.js';
import type { GatewayMode, GatewayOperationClass } from './operation-class.js';
import { GATEWAY_POLICY, evaluatePolicy } from './principal-policy.js';
import type {
  FieldRestriction,
  PolicyCall,
  PolicyDecision,
  PolicyDenyReason,
  PolicyFacts,
} from './principal-policy.js';

/**
 * Design §5.1 transcribed by hand, independent of GATEWAY_POLICY. Each entry lists the allowed
 * modes: `U`/`A` for user/app, `+req` for a required fact, `/restriction` for a field limit.
 */
const EXPECTED: Readonly<Record<GatewayOperationClass, Readonly<Record<PrincipalType, string>>>> = {
  DISPLAY_READ: { USER: 'U', AGENT_ON_BEHALF_OF_USER: 'U', APP: '', SYSTEM_JOB: '' },
  SOURCE_IMPORT: { USER: 'U', AGENT_ON_BEHALF_OF_USER: '', APP: '', SYSTEM_JOB: '' },
  SOURCE_VERSION_METADATA: {
    USER: 'U/version',
    AGENT_ON_BEHALF_OF_USER: '',
    APP: 'A/version',
    SYSTEM_JOB: 'A/version',
  },
  CONTEXT_RESOLUTION_INTERACTIVE: {
    USER: 'U',
    AGENT_ON_BEHALF_OF_USER: 'U',
    APP: '',
    SYSTEM_JOB: '',
  },
  CONTEXT_REFRESH_BACKGROUND: {
    USER: '',
    AGENT_ON_BEHALF_OF_USER: '',
    APP: 'A+scope',
    SYSTEM_JOB: 'A+scope',
  },
  WORK_ITEM_WRITE: {
    USER: 'U A+rule',
    AGENT_ON_BEHALF_OF_USER: '',
    APP: 'A+rule',
    SYSTEM_JOB: 'A+rule',
  },
  // Agents denied: S00 §19.9 is stricter than design §5.1.
  LINK_METADATA_SYNC: {
    USER: 'U',
    AGENT_ON_BEHALF_OF_USER: '',
    APP: 'A/link',
    SYSTEM_JOB: 'A/link',
  },
  IDENTITY_LOOKUP: {
    USER: 'U',
    AGENT_ON_BEHALF_OF_USER: 'U',
    APP: 'A/identity',
    SYSTEM_JOB: 'A/identity',
  },
  // Users denied: design §5.1 is stricter than S00 §19.9.
  HEALTH_PROBE: { USER: '', AGENT_ON_BEHALF_OF_USER: '', APP: 'A', SYSTEM_JOB: 'A' },
  STATUS_REFLECTION_WRITE: {
    USER: '',
    AGENT_ON_BEHALF_OF_USER: '',
    APP: 'A+rule',
    SYSTEM_JOB: 'A+rule',
  },
  GRAPH_CONNECTOR_PUBLISH: {
    USER: '',
    AGENT_ON_BEHALF_OF_USER: '',
    APP: 'A+optin',
    SYSTEM_JOB: 'A+optin',
  },
};

type Requirement = 'scope' | 'rule' | 'optin';
type ExpectedCell = { readonly requirement?: Requirement; readonly restriction: FieldRestriction };

const RESTRICTIONS: Readonly<Record<string, FieldRestriction>> = {
  version: 'VERSION_METADATA_ONLY',
  link: 'LINK_METADATA_ONLY',
  identity: 'IDENTITY_METADATA_ONLY',
};
const DENY_FOR: Readonly<Record<Requirement, PolicyDenyReason>> = {
  scope: 'REGISTER_SCOPE',
  rule: 'RULE',
  optin: 'OPT_IN',
};

function expectedCell(
  operationClass: GatewayOperationClass,
  principalType: PrincipalType,
  mode: GatewayMode,
): ExpectedCell | undefined {
  for (const entry of EXPECTED[operationClass][principalType].split(' ')) {
    const match = /^([UA])(?:\+(scope|rule|optin))?(?:\/(version|link|identity))?$/.exec(entry);
    if (match === null || (match[1] === 'U') !== (mode === 'USER')) continue;
    const requirement = match[2] as Requirement | undefined;
    const restriction = match[3] === undefined ? 'NONE' : RESTRICTIONS[match[3]];
    return { ...(requirement === undefined ? {} : { requirement }), restriction: restriction! };
  }
  return undefined;
}

const ALL_FACTS: PolicyFacts = {
  registerScopeApproved: true,
  ruleCoversTarget: true,
  optIn: true,
  userTokenAvailable: true,
};

const REFERENCES = {
  registerScope: {
    contractRef: 'context:quality-register@1.0.0',
    scopeKey: 'ncr-open',
    queryFingerprint: 'sha256:abc',
  },
  workItemRule: { connectionId: 'ixn_01JF0000000000000000000000', ruleKey: 'capa-issue' },
} as const;

const callFor = (operationClass: GatewayOperationClass, as: GatewayMode): PolicyCall => ({
  operationClass,
  as,
  ...REFERENCES,
});

function* combinations(): Generator<[GatewayOperationClass, PrincipalType, GatewayMode]> {
  for (const operationClass of GATEWAY_OPERATION_CLASSES) {
    for (const principalType of PRINCIPAL_TYPES) {
      for (const mode of GATEWAY_MODES) yield [operationClass, principalType, mode];
    }
  }
}

type Observation = {
  readonly key: string;
  readonly allFacts: string;
  readonly withoutRequiredFacts: string;
  readonly noFacts: string;
  readonly unreferenced: string;
  readonly noUserToken: string;
};

const summarize = (decision: PolicyDecision): string =>
  decision.allowed
    ? `allow ${decision.as} ${decision.restriction} ${decision.accessContext}`
    : `deny ${decision.reason} ${decision.code}`;

/** What design §5.1 says each fact scenario must produce for one combination. */
function expectedObservation(
  key: string,
  cell: ExpectedCell | undefined,
  mode: GatewayMode,
): Observation {
  if (cell === undefined) {
    const denied = 'deny PRINCIPAL_MODE FORBIDDEN';
    return {
      key,
      allFacts: denied,
      withoutRequiredFacts: denied,
      noFacts: denied,
      unreferenced: denied,
      noUserToken: denied,
    };
  }
  const allow = `allow ${mode} ${cell.restriction} ${mode === 'USER' ? 'INVOKING_USER' : 'APP_SERVICE_PRINCIPAL'}`;
  const noToken = mode === 'USER' ? 'deny NO_USER_TOKEN UNAUTHENTICATED' : allow;
  const missing =
    cell.requirement === undefined ? undefined : `deny ${DENY_FOR[cell.requirement]} FORBIDDEN`;
  const needsReference = cell.requirement === 'scope' || cell.requirement === 'rule';
  return {
    key,
    allFacts: allow,
    withoutRequiredFacts: missing ?? allow,
    noFacts: missing ?? noToken,
    unreferenced: needsReference ? (missing ?? allow) : allow,
    noUserToken: noToken,
  };
}

describe('GATEWAY_POLICY (design §5.1)', () => {
  it('has a row for every operation class and a cell for every principal type', () => {
    expect(Object.keys(GATEWAY_POLICY)).toEqual([...GATEWAY_OPERATION_CLASSES]);
    for (const row of Object.values(GATEWAY_POLICY)) {
      expect(Object.keys(row).sort()).toEqual([...PRINCIPAL_TYPES].sort());
    }
  });

  it('is frozen', () => {
    expect(Object.isFrozen(GATEWAY_POLICY)).toBe(true);
    expect(Object.isFrozen(GATEWAY_POLICY.WORK_ITEM_WRITE)).toBe(true);
    expect(Object.isFrozen(GATEWAY_POLICY.WORK_ITEM_WRITE.USER.APP?.requires)).toBe(true);
  });

  it('matches the transcribed table for every principal × class × mode', () => {
    const observed: Observation[] = [];
    const expected: Observation[] = [];
    for (const [operationClass, principalType, mode] of combinations()) {
      const principal = PRINCIPALS[principalType];
      const call = callFor(operationClass, mode);
      const key = `${operationClass}/${principalType}/${mode}`;
      observed.push({
        key,
        allFacts: summarize(evaluatePolicy(principal, call, ALL_FACTS)),
        withoutRequiredFacts: summarize(
          evaluatePolicy(principal, call, { userTokenAvailable: true }),
        ),
        noFacts: summarize(evaluatePolicy(principal, call, {})),
        unreferenced: summarize(evaluatePolicy(principal, { operationClass, as: mode }, ALL_FACTS)),
        noUserToken: summarize(
          evaluatePolicy(principal, call, { ...ALL_FACTS, userTokenAvailable: false }),
        ),
      });
      expected.push(
        expectedObservation(key, expectedCell(operationClass, principalType, mode), mode),
      );
    }
    expect(observed).toHaveLength(GATEWAY_OPERATION_CLASSES.length * PRINCIPAL_TYPES.length * 2);
    expect(observed).toEqual(expected);
  });

  it('never falls back from user to app', () => {
    const modesUsed = new Set<GatewayMode>();
    for (const [operationClass, principalType] of combinations()) {
      for (const facts of [ALL_FACTS, { ...ALL_FACTS, userTokenAvailable: false }, {}]) {
        const call = callFor(operationClass, 'USER');
        const decision = evaluatePolicy(PRINCIPALS[principalType], call, facts);
        if (decision.allowed) modesUsed.add(decision.as);
      }
    }
    expect([...modesUsed]).toEqual(['USER']);
  });

  it('only ever allows the user mode to user-invoked display, import and interactive reads', () => {
    for (const operationClass of [
      'DISPLAY_READ',
      'SOURCE_IMPORT',
      'CONTEXT_RESOLUTION_INTERACTIVE',
    ] as const) {
      for (const principalType of PRINCIPAL_TYPES) {
        expect(GATEWAY_POLICY[operationClass][principalType].APP).toBeUndefined();
      }
      expect(GATEWAY_POLICY[operationClass].APP).toEqual({});
      expect(GATEWAY_POLICY[operationClass].SYSTEM_JOB).toEqual({});
    }
  });
});

describe('evaluatePolicy edge cases', () => {
  it('lets a SYSTEM_JOB write work items only as the app with a rule (S15-DR-017)', () => {
    const job = PRINCIPALS.SYSTEM_JOB;
    expect(evaluatePolicy(job, callFor('WORK_ITEM_WRITE', 'USER'), ALL_FACTS)).toMatchObject({
      allowed: false,
      reason: 'PRINCIPAL_MODE',
    });
    const allowed = evaluatePolicy(job, callFor('WORK_ITEM_WRITE', 'APP'), ALL_FACTS);
    expect(allowed).toMatchObject({ allowed: true, as: 'APP' });
    expect(allowed).not.toHaveProperty('onBehalfOf');
  });

  it('records onBehalfOf for a SYSTEM_JOB that names the authorizing user', () => {
    const decision = evaluatePolicy(
      { type: 'SYSTEM_JOB', jobKey: 'integration.dispatch', onBehalfOf: 'acc-user-1' },
      callFor('WORK_ITEM_WRITE', 'APP'),
      ALL_FACTS,
    );
    expect(decision).toMatchObject({ allowed: true, onBehalfOf: 'acc-user-1' });
  });

  it('lets a user write a work item as the app only when a rule covers the target', () => {
    const user = PRINCIPALS.USER;
    const call = callFor('WORK_ITEM_WRITE', 'APP');
    expect(evaluatePolicy(user, call, ALL_FACTS)).toMatchObject({ allowed: true, as: 'APP' });
    expect(evaluatePolicy(user, call, { ...ALL_FACTS, ruleCoversTarget: false })).toMatchObject({
      allowed: false,
      reason: 'RULE',
    });
  });
});

describe('agreement with the S03 principal policy (contracts)', () => {
  const S03_CLASS: Partial<Record<GatewayOperationClass, AtlassianOperationClass>> = {
    DISPLAY_READ: 'READ_CONTENT_FOR_DISPLAY',
    SOURCE_IMPORT: 'IMPORT_SOURCE',
    SOURCE_VERSION_METADATA: 'DETECT_SOURCE_VERSION_METADATA',
    CONTEXT_RESOLUTION_INTERACTIVE: 'CONTEXT_RESOLUTION_INTERACTIVE',
    CONTEXT_REFRESH_BACKGROUND: 'CONTEXT_REFRESH_BACKGROUND',
    WORK_ITEM_WRITE: 'JIRA_ISSUE_CREATE_LINK',
    IDENTITY_LOOKUP: 'IDENTITY_LOOKUP',
  };
  const S03_MODES: Readonly<Record<PrincipalPolicyRule, readonly GatewayMode[]>> = {
    DENIED: [],
    AS_USER: ['USER'],
    AS_USER_OR_APP_WITH_GRANT: ['USER', 'APP'],
    AS_APP: ['APP'],
    AS_APP_METADATA_ONLY: ['APP'],
    AS_APP_IDENTITY_METADATA_ONLY: ['APP'],
    AS_APP_WITH_GRANT: ['APP'],
    DRAFT_ONLY: [],
    IF_AUTHORIZED: [],
    CONTINUATIONS_ONLY: [],
  };
  /** Design §5.1 lets a user read version metadata as themselves; S03's table denies it. */
  const KNOWN_DIVERGENCES = new Set(['SOURCE_VERSION_METADATA/USER']);

  it('allows the same modes on every shared row, apart from listed divergences', () => {
    for (const [operationClass, s03Class] of Object.entries(S03_CLASS)) {
      for (const principalType of PRINCIPAL_TYPES) {
        if (KNOWN_DIVERGENCES.has(`${operationClass}/${principalType}`)) continue;
        const ours = Object.keys(
          GATEWAY_POLICY[operationClass as GatewayOperationClass][principalType],
        ).sort();
        const theirs = [...S03_MODES[PRINCIPAL_POLICY[s03Class][principalType]]].sort();
        expect(ours, `${operationClass}/${principalType}`).toEqual(theirs);
      }
    }
  });
});

describe('enforcePolicy and authorizeCall', () => {
  const gatewayCall = (
    principalType: PrincipalType,
    operationClass: GatewayOperationClass,
    as: GatewayMode,
    extra: Partial<GatewayCall> = {},
  ): GatewayCall => ({
    ctx: contextFor(PRINCIPALS[principalType]),
    operationClass,
    as,
    ...extra,
  });

  it('rejects an APP display read with FORBIDDEN and a policy_violation signal (S15-AC-003)', async () => {
    const signals: PolicyViolationSignal[] = [];
    const provider = vi.fn();
    const call = gatewayCall('APP', 'DISPLAY_READ', 'APP');
    const error = await authorizeCall(call, provider, {
      onPolicyViolation: (s) => signals.push(s),
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GatewayError);
    expect(error).toMatchObject({
      code: 'FORBIDDEN',
      messageKey: 'pos.error.forbidden',
      retryable: false,
      detail: { policyReason: 'PRINCIPAL_MODE' },
    });
    expect(provider).not.toHaveBeenCalled();
    expect(signals).toEqual([
      {
        event: 'gateway.policy_violation',
        tenantId: call.ctx.tenantId,
        correlationId: call.ctx.correlationId,
        surface: 'SCHEDULED',
        principalType: 'APP',
        operationClass: 'DISPLAY_READ',
        as: 'APP',
        reason: 'PRINCIPAL_MODE',
        code: 'FORBIDDEN',
      },
    ]);
  });

  it('rejects agents importing sources or writing work items (S15-AC-004)', async () => {
    for (const operationClass of ['SOURCE_IMPORT', 'WORK_ITEM_WRITE'] as const) {
      for (const as of GATEWAY_MODES) {
        const call = gatewayCall('AGENT_ON_BEHALF_OF_USER', operationClass, as, REFERENCES);
        await expect(authorizeCall(call, () => Promise.resolve(ALL_FACTS))).rejects.toMatchObject({
          code: 'FORBIDDEN',
        });
      }
    }
  });

  it('gates background refresh on an approved register scope (S15-AC-005)', async () => {
    const call = gatewayCall('SYSTEM_JOB', 'CONTEXT_REFRESH_BACKGROUND', 'APP', {
      registerScope: REFERENCES.registerScope,
    });
    const signals: PolicyViolationSignal[] = [];
    const hooks = { onPolicyViolation: (s: PolicyViolationSignal) => signals.push(s) };

    await expect(
      authorizeCall(call, () => Promise.resolve({ registerScopeApproved: false }), hooks),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', detail: { policyReason: 'REGISTER_SCOPE' } });
    expect(signals.map((s) => s.reason)).toEqual(['REGISTER_SCOPE']);

    const provider = vi.fn(() => Promise.resolve({ registerScopeApproved: true }));
    await expect(authorizeCall(call, provider, hooks)).resolves.toMatchObject({
      allowed: true,
      as: 'APP',
      accessContext: 'APP_SERVICE_PRINCIPAL',
    });
    expect(provider).toHaveBeenCalledWith(call, ['APPROVED_REGISTER_SCOPE']);
  });

  it('fails a user call without a user token as UNAUTHENTICATED, never as the app', async () => {
    const call: GatewayCall = {
      ctx: contextFor(PRINCIPALS.USER, { tokens: { user: false, app: true } }),
      operationClass: 'DISPLAY_READ',
      as: 'USER',
    };
    await expect(authorizeCall(call, undefined)).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
      detail: { policyReason: 'NO_USER_TOKEN' },
    });
  });

  it('takes token availability from the context, not from the facts provider', async () => {
    const call: GatewayCall = {
      ctx: contextFor(PRINCIPALS.USER, { tokens: { user: false, app: true } }),
      operationClass: 'WORK_ITEM_WRITE',
      as: 'USER',
    };
    const lying = () => Promise.resolve({ userTokenAvailable: true } as PolicyFacts);
    await expect(authorizeCall(call, lying)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('denies fact-gated cells when no provider is configured', async () => {
    const call = gatewayCall('APP', 'GRAPH_CONNECTOR_PUBLISH', 'APP');
    await expect(authorizeCall(call, undefined)).rejects.toMatchObject({
      code: 'FORBIDDEN',
      detail: { policyReason: 'OPT_IN' },
    });
  });

  it('skips the provider for cells without requirements', async () => {
    const provider = vi.fn(() => Promise.resolve({}));
    await authorizeCall(gatewayCall('USER', 'DISPLAY_READ', 'USER'), provider);
    expect(provider).not.toHaveBeenCalled();
  });

  it('maps a provider failure to DEPENDENCY_UNAVAILABLE, never to an allow', async () => {
    const call = gatewayCall('APP', 'CONTEXT_REFRESH_BACKGROUND', 'APP', REFERENCES);
    const failing = () => Promise.reject(new Error('registry down'));
    await expect(authorizeCall(call, failing)).rejects.toMatchObject({
      code: 'DEPENDENCY_UNAVAILABLE',
    });
  });

  it('still denies when the violation hook throws', () => {
    const call = gatewayCall('APP', 'DISPLAY_READ', 'APP');
    const throwing = () => {
      throw new Error('logger down');
    };
    expect(() => enforcePolicy(call, ALL_FACTS, { onPolicyViolation: throwing })).toThrow(
      GatewayError,
    );
  });
});
