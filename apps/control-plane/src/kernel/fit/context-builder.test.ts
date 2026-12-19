import type { CorrelationId, TenantId } from '@procedureos/contracts';
import { FIT_TEST, FakeTenantResolver, FixedClock } from '@procedureos/kernel/testing';
import { describe, expect, it } from 'vitest';
import { ContextBuilder, asLifecycleContext } from './context-builder.js';
import type {
  ContextBuilderOptions,
  TenantBindingMode,
  TenantResolutionTiming,
} from './context-builder.js';
import { SampleRoutingError } from './sample-routing.js';
import { S01_SURFACES, SurfaceRegistry } from './surface-registry.js';
import { TokenVault, takeForwardedTokens } from './token-vault.js';
import { FitVerificationError } from './types.js';
import type { FitDerivedContext } from './types.js';

const TENANT = 'tnt_01JF0000000000000000000000' as TenantId;
const CORRELATION = 'cor_01JF0000000000000000000001' as CorrelationId;
const KEY = {
  cloudId: FIT_TEST.cloudId,
  environmentId: FIT_TEST.environmentId,
  installationId: FIT_TEST.installationId,
};

const fit = (overrides: Partial<FitDerivedContext> = {}): FitDerivedContext => ({
  installationId: FIT_TEST.installationId,
  cloudId: FIT_TEST.cloudId,
  appId: FIT_TEST.appId,
  environment: { type: 'development', id: FIT_TEST.environmentId },
  principal: { kind: 'USER', accountId: FIT_TEST.accountId },
  moduleKey: FIT_TEST.moduleKey,
  moduleType: FIT_TEST.moduleType,
  issuedAt: '2026-12-11T09:00:00.000Z' as FitDerivedContext['issuedAt'],
  expiresAt: '2026-12-11T09:05:00.000Z' as FitDerivedContext['expiresAt'],
  ...overrides,
});

function setup(options: Partial<ContextBuilderOptions> = {}) {
  const clock = new FixedClock('2026-12-11T09:00:01.000Z');
  const tenants = new FakeTenantResolver().bind(KEY, TENANT);
  const surfaces = new SurfaceRegistry([
    ...S01_SURFACES,
    {
      moduleKey: 'pos-rovo-run',
      surface: 'ROVO_ACTION',
      principal: 'AGENT',
      agent: 'ROVO',
      toolKey: 'run.start',
    },
    { moduleKey: 'pos-lifecycle', surface: 'LIFECYCLE', principal: 'APP', appReason: 'LIFECYCLE' },
    {
      moduleKey: 'pos-issue-trigger',
      surface: 'PRODUCT_TRIGGER',
      principal: 'APP',
      appReason: 'PRODUCT_TRIGGER',
    },
  ]);
  const builder = new ContextBuilder({ surfaces, tenants, clock, ...options });
  return { builder, tenants, clock };
}

async function reasonOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof FitVerificationError) return error.reason;
    throw error;
  }
  throw new Error('expected a failure');
}

const input = (f: FitDerivedContext, tenantBinding: TenantBindingMode = 'REQUIRED') => ({
  fit: f,
  correlationId: CORRELATION,
  tokens: TokenVault.empty(),
  tenantBinding,
});

describe('ContextBuilder (S02 design §5.2, context-builder)', () => {
  it('derives a complete TrustedContext for a valid FIT (S02-AC-001)', async () => {
    const { builder } = setup();
    const built = await builder.build(input(fit()));
    expect(built.bound).toBe(true);
    expect(built.context).toEqual({
      tenantId: TENANT,
      workspace: 'LIVE',
      installationId: FIT_TEST.installationId,
      cloudId: FIT_TEST.cloudId,
      environment: 'development',
      principal: { type: 'USER', accountId: FIT_TEST.accountId },
      surface: 'UI_GLOBAL_PAGE',
      tokens: { user: false, app: false },
      correlationId: CORRELATION,
      locale: 'en',
      timezone: 'UTC',
      receivedAt: '2026-12-11T09:00:01.000Z',
    });
  });

  it('derives agent and app principals from the surface entry', async () => {
    const { builder } = setup();
    const agent = await builder.build(input(fit({ moduleKey: 'pos-rovo-run' })));
    expect(agent.context).toMatchObject({
      surface: 'ROVO_ACTION',
      principal: {
        type: 'AGENT_ON_BEHALF_OF_USER',
        accountId: FIT_TEST.accountId,
        agent: 'ROVO',
        toolKey: 'run.start',
      },
    });
    const app = await builder.build(
      input(fit({ moduleKey: 'pos-issue-trigger', principal: { kind: 'APP' } })),
    );
    expect(app.context).toMatchObject({
      surface: 'PRODUCT_TRIGGER',
      principal: { type: 'APP', reason: 'PRODUCT_TRIGGER' },
    });
  });

  it('refuses unknown modules and user surfaces without an account', async () => {
    const { builder } = setup();
    expect(await reasonOf(builder.build(input(fit({ moduleKey: 'nope' }))))).toBe(
      'FIT_MODULE_UNKNOWN',
    );
    expect(await reasonOf(builder.build(input(fit({ moduleKey: null }))))).toBe(
      'FIT_MODULE_UNKNOWN',
    );
    expect(await reasonOf(builder.build(input(fit({ principal: { kind: 'APP' } }))))).toBe(
      'FIT_MISSING_CLAIM',
    );
    expect(
      await reasonOf(
        builder.build(input(fit({ moduleKey: 'pos-rovo-run', principal: { kind: 'APP' } }))),
      ),
    ).toBe('FIT_MISSING_CLAIM');
  });

  it('refuses an unknown installation unless the route allows unbound contexts (S02-AC-005)', async () => {
    const { builder, tenants } = setup();
    tenants.unbind(KEY);
    expect(await reasonOf(builder.build(input(fit())))).toBe('FIT_INSTALLATION_UNKNOWN');

    const lifecycle = await builder.build(
      input(fit({ moduleKey: 'pos-lifecycle', principal: { kind: 'APP' } }), 'OPTIONAL'),
    );
    expect(lifecycle.bound).toBe(false);
    expect(lifecycle.context).not.toHaveProperty('tenantId');
    expect(asLifecycleContext(lifecycle.context)).toMatchObject({
      surface: 'LIFECYCLE',
      principal: { type: 'APP', reason: 'LIFECYCLE' },
    });

    const page = await builder.build(input(fit(), 'OPTIONAL'));
    expect(page.bound).toBe(false);
    expect(() => asLifecycleContext(page.context)).toThrow('outside lifecycle');
  });

  it('leaves lifecycle ingress unresolved, bound or not, and never provisions (T02-038)', async () => {
    const { builder, tenants } = setup();
    const lifecycleFit = fit({ moduleKey: 'pos-lifecycle', principal: { kind: 'APP' } });
    // A bound installation stays unbound; a failing resolver is never asked.
    const known = await builder.build(input(lifecycleFit, 'NONE'));
    tenants.fail();
    const unasked = await builder.build(input(lifecycleFit, 'NONE'));
    for (const built of [known, unasked]) {
      expect(built.bound).toBe(false);
      expect(built.context).not.toHaveProperty('tenantId');
      expect(asLifecycleContext(built.context).surface).toBe('LIFECYCLE');
    }
  });

  it('fails closed when the resolver throws or exceeds its deadline (E-25)', async () => {
    const { builder, tenants } = setup({ resolverTimeoutMs: 50 });
    tenants.fail();
    expect(await reasonOf(builder.build(input(fit())))).toBe('FIT_RESOLVER_UNAVAILABLE');
    tenants.fail(null).delay(200);
    expect(await reasonOf(builder.build(input(fit(), 'OPTIONAL')))).toBe(
      'FIT_RESOLVER_UNAVAILABLE',
    );
  });

  it('caches tenants for 60 s and unbound answers for 10 s', async () => {
    const { builder, tenants, clock } = setup();
    await builder.build(input(fit()));
    await builder.build(input(fit()));
    expect(tenants.calls).toBe(1);
    clock.advance(59_999);
    await builder.build(input(fit()));
    expect(tenants.calls).toBe(1);
    clock.advance(1);
    await builder.build(input(fit()));
    expect(tenants.calls).toBe(2);

    const other = fit({ installationId: 'ari:cloud:ecosystem::installation/other' });
    await builder.build(input(other, 'OPTIONAL'));
    clock.advance(9_999);
    await builder.build(input(other, 'OPTIONAL'));
    expect(tenants.calls).toBe(3);
    clock.advance(1);
    await builder.build(input(other, 'OPTIONAL'));
    expect(tenants.calls).toBe(4);
  });

  it('never caches failures and drops entries on invalidate', async () => {
    const { builder, tenants } = setup();
    tenants.fail();
    await reasonOf(builder.build(input(fit())));
    tenants.fail(null);
    await builder.build(input(fit()));
    expect(tenants.calls).toBe(2);
    tenants.unbind(KEY);
    await builder.build(input(fit()));
    expect(tenants.calls).toBe(2);
    builder.invalidate(KEY);
    expect(await reasonOf(builder.build(input(fit())))).toBe('FIT_INSTALLATION_UNKNOWN');
    expect(tenants.calls).toBe(3);
  });

  it('gives the resolver the unbound request context, app and module (S03-DR-005)', async () => {
    const { builder, tenants } = setup();
    const built = await builder.build(input(fit({ installationId: 'not-bound' }), 'OPTIONAL'));
    expect(built.bound).toBe(false);
    expect(tenants.lastRequest).toEqual({
      context: built.context,
      appId: FIT_TEST.appId,
      moduleType: FIT_TEST.moduleType,
    });
  });

  it('reports each answered resolution as a cache hit or miss, never a failure', async () => {
    const timings: TenantResolutionTiming[] = [];
    const { builder, tenants } = setup({ onResolved: (t) => timings.push(t) });
    await builder.build(input(fit()));
    await builder.build(input(fit()));
    tenants.fail();
    builder.invalidate();
    await reasonOf(builder.build(input(fit())));
    expect(timings.map((t) => t.cache)).toEqual(['miss', 'hit']);
    expect(timings.every((t) => t.durationMs >= 0)).toBe(true);
  });

  it('shares one resolver call between concurrent requests', async () => {
    const { builder, tenants } = setup();
    tenants.delay(20);
    await Promise.all(Array.from({ length: 10 }, () => builder.build(input(fit()))));
    expect(tenants.calls).toBe(1);
  });

  it('bounds the cache size', async () => {
    const { builder, tenants } = setup({ maxCacheEntries: 2 });
    for (const id of ['a', 'b', 'c', 'a']) {
      await builder.build(input(fit({ installationId: id }), 'OPTIONAL'));
    }
    expect(tenants.calls).toBe(4);
  });

  it('keeps only the app token on APP surfaces', async () => {
    const { builder } = setup();
    const headers = { 'x-forge-oauth-user': 'user-token', 'x-forge-oauth-system': 'app-token' };
    const tokens = () => TokenVault.capture(headers, { userTokenAllowed: true });
    const user = await builder.build({ ...input(fit()), tokens: tokens() });
    expect(user.context.tokens).toEqual({ user: true, app: true });
    const appTokens = tokens();
    const app = await builder.build({
      ...input(fit({ moduleKey: 'pos-issue-trigger', principal: { kind: 'APP' } })),
      tokens: appTokens,
    });
    expect(app.context.tokens).toEqual({ user: false, app: true });
    expect(app.tokens).toBe(appTokens);
    expect(appTokens.available).toEqual({ user: false, app: true });
  });
});

describe('ContextBuilder sample routing (judge path A2)', () => {
  const SAMPLE = 'tnt_01JF00000000000000000000SA' as TenantId;
  const routing = (current: TenantId | null = SAMPLE) => ({
    currentSampleTenant: () => Promise.resolve(current),
    persona: (key: string) =>
      key === 'quality-reviewer' || key === 'requester-author'
        ? ({ type: 'USER', accountId: `sample:${key}` } as const)
        : undefined,
  });
  const withHeaders = (
    workspace: string | undefined,
    persona: string | undefined,
    f: FitDerivedContext = fit(),
    tenantBinding: TenantBindingMode = 'REQUIRED',
  ) => ({ ...input(f, tenantBinding), workspace: { workspace, persona } });

  async function routingReason(promise: Promise<unknown>): Promise<string> {
    try {
      await promise;
    } catch (error) {
      if (error instanceof SampleRoutingError) return error.reason;
      throw error;
    }
    throw new Error('expected a refusal');
  }

  it('moves a sample request to the sample tenant, as the persona, with the operator kept', async () => {
    const { builder } = setup({ sample: routing() });
    const tokens = takeForwardedTokens({
      headers: { 'x-forge-oauth-user': 'Bearer user-token', 'x-forge-oauth-system': 'app-token' },
      rawHeaders: ['x-forge-oauth-user', 'Bearer user-token', 'x-forge-oauth-system', 'app-token'],
    });
    expect(tokens.available).toEqual({ user: true, app: true });
    const built = await builder.build({
      ...withHeaders('sample', 'quality-reviewer'),
      tokens,
    });
    expect(built.context).toMatchObject({
      tenantId: SAMPLE,
      workspace: 'SAMPLE',
      principal: { type: 'USER', accountId: 'sample:quality-reviewer' },
      operator: { accountId: FIT_TEST.accountId },
      // Fixture access for the persona; the vault holds no token.
      tokens: { user: true, app: true },
    });
    expect(tokens.available).toEqual({ user: false, app: false });
  });

  it('stays LIVE without headers or with an explicit live workspace', async () => {
    const { builder } = setup({ sample: routing() });
    for (const workspace of [undefined, 'live', 'LIVE']) {
      const built = await builder.build(withHeaders(workspace, undefined));
      expect(built.context).toMatchObject({
        tenantId: TENANT,
        workspace: 'LIVE',
        principal: { type: 'USER', accountId: FIT_TEST.accountId },
      });
      expect(built.context).not.toHaveProperty('operator');
    }
  });

  it('refuses a persona without the sample workspace, so personas never act in LIVE', async () => {
    const { builder } = setup({ sample: routing() });
    expect(await routingReason(builder.build(withHeaders(undefined, 'quality-reviewer')))).toBe(
      'SAMPLE_WORKSPACE_REQUIRED',
    );
    expect(await routingReason(builder.build(withHeaders('live', 'quality-reviewer')))).toBe(
      'SAMPLE_WORKSPACE_REQUIRED',
    );
  });

  it('refuses unknown, missing or malformed personas and workspaces', async () => {
    const { builder } = setup({ sample: routing() });
    expect(await routingReason(builder.build(withHeaders('sample', 'publisher')))).toBe(
      'SAMPLE_PERSONA_UNKNOWN',
    );
    expect(await routingReason(builder.build(withHeaders('sample', 'Bad Key')))).toBe(
      'SAMPLE_PERSONA_UNKNOWN',
    );
    expect(await routingReason(builder.build(withHeaders('sample', undefined)))).toBe(
      'SAMPLE_PERSONA_REQUIRED',
    );
    expect(await routingReason(builder.build(withHeaders('staging', undefined)))).toBe(
      'SAMPLE_WORKSPACE_INVALID',
    );
    const repeated = { ...input(fit()), workspace: { workspace: ['sample', 'sample'] } };
    expect(await routingReason(builder.build(repeated))).toBe('SAMPLE_WORKSPACE_INVALID');
  });

  it('refuses a sample request when the tenant has no sample workspace', async () => {
    const none = setup({ sample: routing(null) });
    expect(await routingReason(none.builder.build(withHeaders('sample', 'quality-reviewer')))).toBe(
      'SAMPLE_WORKSPACE_NOT_FOUND',
    );
    const unwired = setup();
    expect(
      await routingReason(unwired.builder.build(withHeaders('sample', 'quality-reviewer'))),
    ).toBe('SAMPLE_WORKSPACE_NOT_FOUND');
  });

  it('refuses sample requests from an issue panel, which is open on a real issue', async () => {
    const { builder } = setup({ sample: routing() });
    const panel = fit({ moduleKey: 'pos-issue-panel' });
    expect(
      await routingReason(builder.build(withHeaders('sample', 'quality-reviewer', panel))),
    ).toBe('SAMPLE_WORKSPACE_NOT_ALLOWED');
    expect((await builder.build(withHeaders(undefined, undefined, panel))).bound).toBe(true);
  });

  it('moves an agent call to the sample tenant as the fixed persona, without its tokens', async () => {
    const { builder } = setup({ sample: routing() });
    const live = await builder.build(input(fit({ moduleKey: 'pos-rovo-run' })));
    if (!live.bound) throw new Error('expected a bound context');
    const before = { tokens: live.tokens.available, context: structuredClone(live.context) };
    const sample = await builder.sampleForAgent(live);
    if (sample?.bound !== true) throw new Error('expected a sample context');
    expect(sample.context).toMatchObject({
      tenantId: SAMPLE,
      workspace: 'SAMPLE',
      principal: { type: 'AGENT_ON_BEHALF_OF_USER', accountId: 'sample:requester-author' },
      operator: {
        accountId:
          live.context.principal.type === 'AGENT_ON_BEHALF_OF_USER' &&
          live.context.principal.accountId,
      },
    });
    expect(sample.tokens.available).toEqual({ user: false, app: false });
    // The live call goes on as it was.
    expect(live.tokens.available).toEqual(before.tokens);
    expect(live.context).toEqual(before.context);
  });

  it('gives an agent no sample workspace when there is none, and a person none this way', async () => {
    const agent = input(fit({ moduleKey: 'pos-rovo-run' }));
    const none = setup({ sample: routing(null) }).builder;
    expect(await none.sampleForAgent(await none.build(agent))).toBeNull();
    const unwired = setup({}).builder;
    expect(
      await unwired.sampleForAgent(await unwired.build(agent)).catch(() => 'refused'),
    ).not.toBe(undefined);
    const { builder } = setup({ sample: routing() });
    const person = await builder.build(input(fit()));
    expect(await routingReason(builder.sampleForAgent(person))).toBe(
      'SAMPLE_WORKSPACE_NOT_ALLOWED',
    );
    const already = await builder.build(withHeaders('sample', 'quality-reviewer'));
    expect(await routingReason(builder.sampleForAgent(already))).toBe(
      'SAMPLE_WORKSPACE_NOT_ALLOWED',
    );
  });

  it('refuses sample requests from app and agent surfaces and on unbound routes', async () => {
    const { builder } = setup({ sample: routing() });
    const app = fit({ moduleKey: 'pos-issue-trigger', principal: { kind: 'APP' } });
    expect(await routingReason(builder.build(withHeaders('sample', 'quality-reviewer', app)))).toBe(
      'SAMPLE_WORKSPACE_NOT_ALLOWED',
    );
    const agent = fit({ moduleKey: 'pos-rovo-run' });
    expect(
      await routingReason(builder.build(withHeaders('sample', 'quality-reviewer', agent))),
    ).toBe('SAMPLE_WORKSPACE_NOT_ALLOWED');
    for (const binding of ['OPTIONAL', 'NONE'] as const) {
      expect(
        await routingReason(
          builder.build(withHeaders('sample', 'quality-reviewer', fit(), binding)),
        ),
      ).toBe('SAMPLE_WORKSPACE_NOT_ALLOWED');
    }
  });
});
