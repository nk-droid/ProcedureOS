import { describe, expect, it } from 'vitest';
import { PRINCIPAL_TYPES } from '@procedureos/contracts';
import { PRINCIPALS, contextFor } from '../../test/support/context.js';
import { ManualTime } from '../../test/support/manual-time.js';
import { ScriptedTransport, json } from '../../test/support/scripted-transport.js';
import type { GatewayCall } from '../call.js';
import type { PolicyViolationSignal } from '../hooks.js';
import { createGatewayCore } from '../http/request.js';
import type { UpstreamRequest } from '../http/request.js';
import type { ContentAccess } from './content-access.js';
import { contentAccessAllowed, enforceContentAccess } from './content-access.js';
import { GATEWAY_MODES, GATEWAY_OPERATION_CLASSES } from './operation-class.js';
import { FIELD_RESTRICTIONS, evaluatePolicy } from './principal-policy.js';

const ALL_FACTS = {
  registerScopeApproved: true,
  ruleCoversTarget: true,
  optIn: true,
  userTokenAvailable: true,
};
const REFERENCES = {
  registerScope: { contractRef: 'context:x@1.0.0', scopeKey: 'k', queryFingerprint: 'sha256:a' },
  workItemRule: { connectionId: 'ixn_01JF0000000000000000000000', ruleKey: 'r' },
} as const;

describe('contentAccessAllowed (S15-DR-016, S15-DR-040)', () => {
  it('allows metadata to every allowed call and a body only to user import and display', () => {
    const bodyAllowed: string[] = [];
    for (const operationClass of GATEWAY_OPERATION_CLASSES) {
      for (const principalType of PRINCIPAL_TYPES) {
        for (const as of GATEWAY_MODES) {
          const call = { operationClass, as, ...REFERENCES };
          const decision = evaluatePolicy(PRINCIPALS[principalType], call, ALL_FACTS);
          if (!decision.allowed) continue;
          expect(contentAccessAllowed(call, decision, 'METADATA')).toBe(true);
          if (contentAccessAllowed(call, decision, 'BODY')) {
            bodyAllowed.push(`${operationClass}/${principalType}/${as}`);
          }
        }
      }
    }
    expect(bodyAllowed.sort()).toEqual([
      'DISPLAY_READ/AGENT_ON_BEHALF_OF_USER/USER',
      'DISPLAY_READ/USER/USER',
      'SOURCE_IMPORT/USER/USER',
    ]);
  });

  it('never allows a body under a field restriction or in app mode', () => {
    for (const restriction of FIELD_RESTRICTIONS) {
      for (const as of GATEWAY_MODES) {
        const allowed = contentAccessAllowed(
          { operationClass: 'SOURCE_IMPORT', as },
          { as, restriction },
          'BODY',
        );
        expect(allowed).toBe(as === 'USER' && restriction === 'NONE');
      }
    }
  });

  it('treats an unknown access value as a body', () => {
    const call = { operationClass: 'SOURCE_VERSION_METADATA', as: 'APP' } as const;
    const decision = { as: 'APP', restriction: 'VERSION_METADATA_ONLY' } as const;
    expect(contentAccessAllowed(call, decision, 'EVERYTHING' as ContentAccess)).toBe(false);
  });
});

describe('enforceContentAccess in the request pipeline', () => {
  type Echo = { readonly ok: true };
  const schema = {
    safeParse: (input: unknown) =>
      input !== null && typeof input === 'object'
        ? { success: true as const, data: { ok: true as const } }
        : { success: false as const },
  };
  const bodyRead: UpstreamRequest<Echo> = {
    product: 'CONFLUENCE',
    method: 'GET',
    path: '/wiki/api/v2/pages/123',
    query: { 'body-format': 'storage' },
    operation: 'confluence.getPage',
    kind: 'READ',
    access: 'BODY',
    schema,
  };

  function setup() {
    const time = new ManualTime();
    const transport = new ScriptedTransport(time, [json(200, { id: '123' })]);
    const violations: PolicyViolationSignal[] = [];
    const core = createGatewayCore({
      transport,
      clock: time,
      scheduler: time,
      random: () => 0.5,
      hooks: { onPolicyViolation: (s) => violations.push(s) },
    });
    const run = (call: GatewayCall, request: UpstreamRequest<Echo>) =>
      time.run(core.execute(call, request));
    return { transport, violations, run };
  }

  it('rejects an app body read with FORBIDDEN before any I/O and logs the violation', async () => {
    const { transport, violations, run } = setup();
    const call: GatewayCall = {
      ctx: contextFor(PRINCIPALS.SYSTEM_JOB),
      operationClass: 'SOURCE_VERSION_METADATA',
      as: 'APP',
    };
    await expect(run(call, bodyRead)).rejects.toMatchObject({
      code: 'FORBIDDEN',
      detail: { policyReason: 'FIELD_RESTRICTION' },
    });
    expect(transport.calls).toHaveLength(0);
    expect(violations).toEqual([
      expect.objectContaining({
        event: 'gateway.policy_violation',
        principalType: 'SYSTEM_JOB',
        operationClass: 'SOURCE_VERSION_METADATA',
        as: 'APP',
        reason: 'FIELD_RESTRICTION',
        code: 'FORBIDDEN',
      }),
    ]);
  });

  it('rejects a user body read under a metadata-only class', async () => {
    const { transport, run } = setup();
    const call: GatewayCall = {
      ctx: contextFor(PRINCIPALS.USER),
      operationClass: 'SOURCE_VERSION_METADATA',
      as: 'USER',
    };
    await expect(run(call, bodyRead)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(transport.calls).toHaveLength(0);
  });

  it('lets the same class read metadata, and a user import read the body', async () => {
    const { transport, violations, run } = setup();
    const appCall: GatewayCall = {
      ctx: contextFor(PRINCIPALS.SYSTEM_JOB),
      operationClass: 'SOURCE_VERSION_METADATA',
      as: 'APP',
    };
    const metadataRead: UpstreamRequest<Echo> = { ...bodyRead, access: 'METADATA' };
    await expect(run(appCall, metadataRead)).resolves.toMatchObject({ value: { ok: true } });
    const userCall: GatewayCall = {
      ctx: contextFor(PRINCIPALS.USER),
      operationClass: 'SOURCE_IMPORT',
      as: 'USER',
    };
    await expect(run(userCall, bodyRead)).resolves.toMatchObject({
      meta: { principalUsed: 'USER' },
    });
    expect(transport.calls.map((c) => c.as)).toEqual(['APP', 'USER']);
    expect(violations).toEqual([]);
  });

  it('still denies when the violation hook throws', () => {
    const call: GatewayCall = {
      ctx: contextFor(PRINCIPALS.APP),
      operationClass: 'SOURCE_VERSION_METADATA',
      as: 'APP',
    };
    const decision = {
      allowed: true,
      as: 'APP',
      restriction: 'VERSION_METADATA_ONLY',
      accessContext: 'APP_SERVICE_PRINCIPAL',
    } as const;
    const throwing = () => {
      throw new Error('logger down');
    };
    expect(() => {
      enforceContentAccess(call, decision, 'BODY', { onPolicyViolation: throwing });
    }).toThrow(expect.objectContaining({ code: 'FORBIDDEN' }));
  });
});
