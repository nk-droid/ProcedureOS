import { GatewayError } from '@procedureos/atlassian-gateway';
import type { GatewayCall, JiraClient } from '@procedureos/atlassian-gateway';
import { SAMPLE_PERSONA_KEYS } from '@procedureos/contracts';
import type { TrustedContext } from '@procedureos/contracts';
import { FixedClock, trustedContext } from '@procedureos/kernel/testing';
import { describe, expect, it } from 'vitest';
import type { ConfluenceSourcePort } from '../../source/index.js';
import {
  SAMPLE_ADMIN_ACCOUNT,
  SAMPLE_PERSONAS,
  SAMPLE_SOP_PAGE_ID,
  personaPrincipal,
  personaViews,
  sampleAwareConfluence,
  sampleAwareJiraClients,
  sampleConfluenceSource,
  sampleJiraClients,
} from '../index.js';

const clock = new FixedClock('2026-12-19T10:00:00.000Z');
const STORAGE = { representation: 'STORAGE' } as const;
const REGISTER = Object.fromEntries(
  [
    'supplierId',
    'supplierSiteId',
    'receivingPlantId',
    'componentId',
    'componentRevision',
    'dispositionState',
    'severity',
    'nonWaivable',
  ].map((key) => [key, { label: key }]),
);

const sampleCtx = (accountId: string): TrustedContext => ({
  ...trustedContext({ principal: { type: 'USER', accountId } }),
  workspace: 'SAMPLE',
  operator: { accountId: '557058:operator' },
});
const call = (ctx: TrustedContext, as: 'USER' | 'APP' = 'USER'): GatewayCall => ({
  ctx,
  operationClass: 'CONTEXT_RESOLUTION_INTERACTIVE',
  as,
});

describe('sample personas', () => {
  it('are the contract’s persona keys, with synthetic accounts only', () => {
    expect(SAMPLE_PERSONAS.map((p) => p.key)).toEqual([...SAMPLE_PERSONA_KEYS]);
    for (const persona of SAMPLE_PERSONAS) {
      expect(persona.accountId).toBe(`sample:${persona.key}`);
      expect(persona.displayName).toMatch(/\(sample\)$/);
    }
    expect(personaViews().map((v) => Object.keys(v).sort())).toEqual(
      SAMPLE_PERSONAS.map(() => ['displayName', 'key', 'roles']),
    );
  });

  it('resolve a known key to its principal and nothing else', () => {
    expect(personaPrincipal('control-owner')).toEqual({
      type: 'USER',
      accountId: 'sample:control-owner',
    });
    expect(personaPrincipal('admin')).toBeUndefined();
    expect(personaPrincipal('557058:persona-u1')).toBeUndefined();
  });
});

describe('the sample-aware ports', () => {
  it('send sample contexts to the fixture and live ones to the gateway', () => {
    const seen: string[] = [];
    const client = (name: string) => (): JiraClient => {
      seen.push(name);
      return {} as JiraClient;
    };
    const jira = sampleAwareJiraClients(client('live'), client('sample'));
    jira(call(trustedContext()));
    jira(call(sampleCtx('sample:requester-author')));
    expect(seen).toEqual(['live', 'sample']);
  });

  it('route Confluence reads the same way', async () => {
    const port = (name: string): ConfluenceSourcePort => ({
      getPageForImport: () => Promise.reject(new Error(name)),
      getPageVersionMetadata: () => Promise.reject(new Error(name)),
      checkPageReadAccess: () => Promise.resolve(name === 'sample' ? 'ALLOWED' : 'NOT_FOUND'),
    });
    const confluence = sampleAwareConfluence(port('live'), port('sample'));
    expect(await confluence.checkPageReadAccess(trustedContext(), 'USER', '1')).toBe('NOT_FOUND');
    expect(
      await confluence.checkPageReadAccess(sampleCtx('sample:quality-reviewer'), 'USER', '1'),
    ).toBe('ALLOWED');
  });
});

describe('the sample Jira', () => {
  const jira = sampleJiraClients({ clock, registerFields: REGISTER });

  it('has one administrator, the internal sample administrator', async () => {
    const admin = await jira(call(sampleCtx(SAMPLE_ADMIN_ACCOUNT))).isSiteOrProductAdmin();
    const persona = await jira(call(sampleCtx('sample:control-owner'))).isSiteOrProductAdmin();
    expect([admin.admin, persona.admin]).toEqual([true, false]);
  });

  it('knows the sample accounts only', async () => {
    const { users } = await jira(call(sampleCtx(SAMPLE_ADMIN_ACCOUNT), 'APP')).getUsers([
      'sample:requester-author',
      '557058:a-real-account',
    ]);
    expect(users.map((u) => u.accountId)).toEqual(['sample:requester-author']);
  });

  it('takes no writes', async () => {
    const client = jira(call(sampleCtx('sample:requester-author')));
    await expect(
      client.createIssue({} as Parameters<JiraClient['createIssue']>[0]),
    ).rejects.toBeInstanceOf(GatewayError);
  });
});

describe('the sample Confluence', () => {
  let version: 1 | 2 = 1;
  const confluence = sampleConfluenceSource({ clock, pageVersion: () => Promise.resolve(version) });
  const author = sampleCtx('sample:requester-author');

  it('serves SOP-SQ-001 v1.0 until the revision is published, then v1.1', async () => {
    const first = await confluence.getPageForImport(author, 'USER', SAMPLE_SOP_PAGE_ID, STORAGE);
    version = 2;
    const second = await confluence.getPageForImport(author, 'USER', SAMPLE_SOP_PAGE_ID, STORAGE);
    const old = await confluence.getPageForImport(author, 'USER', SAMPLE_SOP_PAGE_ID, {
      ...STORAGE,
      version: 1,
    });
    expect([first.version, second.version, old.version]).toEqual([1, 2, 1]);
    expect(second.body).not.toEqual(first.body);
  });

  it('reads as the persona only, and never for a live context', async () => {
    await expect(
      confluence.getPageForImport(author, 'APP', SAMPLE_SOP_PAGE_ID, STORAGE),
    ).rejects.toBeInstanceOf(GatewayError);
    await expect(
      confluence.checkPageReadAccess(trustedContext(), 'USER', SAMPLE_SOP_PAGE_ID),
    ).rejects.toBeInstanceOf(GatewayError);
  });
});
