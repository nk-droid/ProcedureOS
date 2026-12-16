import { GatewayError } from '@procedureos/atlassian-gateway';
import type { Clock, Instant, TenantId } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import type { JiraPrincipal } from '../../ports/jira-register.port.js';
import { gatewaySiteSource } from './gateway-port.js';
import { SITE_CACHE_TTL_MS, SiteResolutionError, createSiteResolver } from './site-resolver.js';
import type { SiteSource } from './site-resolver.js';

const TENANT = 'tnt_01JF0000000000000000000000' as TenantId;
const OTHER = 'tnt_01JF0000000000000000000001' as TenantId;
const USER: JiraPrincipal = { kind: 'USER', accountId: 'acc-1', accessContext: 'INVOKING_USER' };
const LABELS = { severity: 'POS Severity', componentId: 'POS Component ID' };
const NEED = { fields: ['severity', 'componentId'], projectKeys: ['NSQ'] };

function setup(fields: { id: string; name: string }[], project: string | null = '10001') {
  let t = Date.parse('2026-12-19T10:00:00.000Z');
  const clock: Clock = { now: () => new Date(t).toISOString() as Instant };
  const calls = { fields: 0, project: 0, principals: [] as JiraPrincipal[] };
  const source: SiteSource = {
    fieldList: (p) => {
      calls.fields += 1;
      calls.principals.push(p);
      return Promise.resolve(fields);
    },
    projectId: () => {
      calls.project += 1;
      return Promise.resolve(project);
    },
  };
  const resolver = createSiteResolver({ source, clock, labels: LABELS });
  return { resolver, calls, fields, advance: (ms: number) => (t += ms) };
}

describe('site resolver', () => {
  const site = () => [
    { id: 'customfield_10110', name: 'POS Severity' },
    { id: 'customfield_10103', name: 'POS Component ID' },
    { id: 'summary', name: 'Summary' },
  ];

  it('resolves exact names to the site IDs, as the given principal', async () => {
    const { resolver, calls } = setup(site());
    await expect(resolver.resolve(TENANT, USER, NEED)).resolves.toEqual({
      fieldIds: { severity: 'customfield_10110', componentId: 'customfield_10103' },
      projectIds: { NSQ: '10001' },
    });
    expect(calls.principals).toEqual([USER]);
  });

  it('names a missing field and fails closed', async () => {
    const { resolver } = setup(site().filter((f) => f.name !== 'POS Severity'));
    const error = await resolver.resolve(TENANT, USER, NEED).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SiteResolutionError);
    expect((error as SiteResolutionError).fields).toEqual(['severity']);
    expect((error as Error).message).toContain('no Jira field named "POS Severity"');
  });

  it('refuses a name that matches two fields, never picking one', async () => {
    const { resolver } = setup([...site(), { id: 'customfield_20000', name: 'POS Severity' }]);
    const error = (await resolver.resolve(TENANT, USER, NEED).catch((e: unknown) => e)) as Error;
    expect(error.message).toContain('more than one Jira field named "POS Severity"');
  });

  it('does not match near names (case, spacing) and fails on an unknown project', async () => {
    const near = setup([{ id: 'customfield_1', name: 'pos severity' }]);
    await expect(near.resolver.resolve(TENANT, USER, NEED)).rejects.toBeInstanceOf(
      SiteResolutionError,
    );
    const noProject = setup(site(), null);
    const error = (await noProject.resolver
      .resolve(TENANT, USER, NEED)
      .catch((e: unknown) => e)) as SiteResolutionError;
    expect(error.fields).toEqual(['projectKey']);
  });

  it('only requires the fields a call needs', async () => {
    const { resolver } = setup([{ id: 'customfield_10110', name: 'POS Severity' }]);
    await expect(
      resolver.resolve(TENANT, USER, { fields: ['severity'], projectKeys: ['NSQ'] }),
    ).resolves.toMatchObject({ fieldIds: { severity: 'customfield_10110' } });
  });

  it('serves a second call from the cache per tenant until the TTL passes', async () => {
    const { resolver, calls, advance } = setup(site());
    await resolver.resolve(TENANT, USER, NEED);
    await resolver.resolve(TENANT, USER, NEED);
    expect(calls.fields).toBe(1);
    await resolver.resolve(OTHER, USER, NEED);
    expect(calls.fields).toBe(2);
    advance(SITE_CACHE_TTL_MS - 1);
    await resolver.resolve(TENANT, USER, NEED);
    expect(calls.fields).toBe(2);
    advance(2);
    await resolver.resolve(TENANT, USER, NEED);
    expect(calls.fields).toBe(3);
  });

  it('finds a field the admin created after a failed call, without waiting out the TTL', async () => {
    const { resolver, fields } = setup([{ id: 'customfield_10110', name: 'POS Severity' }]);
    await expect(resolver.resolve(TENANT, USER, NEED)).rejects.toBeInstanceOf(SiteResolutionError);
    fields.push({ id: 'customfield_10103', name: 'POS Component ID' });
    await expect(resolver.resolve(TENANT, USER, NEED)).resolves.toMatchObject({
      fieldIds: { componentId: 'customfield_10103' },
    });
  });
});

describe('gatewaySiteSource', () => {
  it('lists fields and looks up the project by key; an unknown project is null', async () => {
    const source = gatewaySiteSource({
      jira: () =>
        ({
          getFields: () => Promise.resolve({ fields: [{ id: 'customfield_1', name: 'POS X' }] }),
          getProject: (key: string) =>
            key === 'NSQ'
              ? Promise.resolve({ project: { id: '10001' } })
              : Promise.reject(new GatewayError('NOT_FOUND')),
        }) as never,
      context: () => ({ principal: { type: 'USER', accountId: 'acc-1' } }) as never,
    });
    await expect(source.fieldList(USER)).resolves.toEqual([{ id: 'customfield_1', name: 'POS X' }]);
    await expect(source.projectId(USER, 'NSQ')).resolves.toBe('10001');
    await expect(source.projectId(USER, 'ZZZ')).resolves.toBeNull();
  });
});
