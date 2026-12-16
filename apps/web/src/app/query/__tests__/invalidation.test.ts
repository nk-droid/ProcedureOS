import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { PosError } from '../../bridge/errors.js';
import { newIntentKey } from '../../bridge/correlation.js';
import {
  COMMAND_INVALIDATIONS,
  invalidateAfterCommand,
  refreshCapabilitiesAfter,
} from '../invalidation.js';
import { fakeTransport, okResponse, testDataLayer, errResponse } from '../../../test/transport.js';

const KEYS = {
  summary: ['getExecutionSummary', { runId: 'run_A' }],
  otherSummary: ['getExecutionSummary', { runId: 'run_B' }],
  task: ['getTaskView', { runId: 'run_A', stepId: 'stp_A' }],
  inbox: ['listMyTasks', { queue: 'PERSONAL' }],
  library: ['listProcedures', {}],
  caps: ['getMyCapabilities', { resources: [], includeTenant: true }],
  settings: ['getTenantSettings', {}],
  mappings: ['listRoleMappings', {}, { limit: 50 }],
  mapping: ['getRoleMapping', { mappingKey: 'finance-approvers' }],
  preview: ['previewRoleMapping', { mappingKey: 'finance-approvers', expandGroups: true }],
  deadLetters: ['listDeadLetterItems', { status: 'OPEN' }, { limit: 50 }],
  jobHealth: ['getBackgroundJobHealth', {}],
  installation: ['getInstallationDetails', {}],
  overview: ['getAdminHealthOverview', {}],
} as const;

function seeded(): QueryClient {
  const client = new QueryClient();
  for (const key of Object.values(KEYS)) client.setQueryData(key, { seeded: true });
  return client;
}

const invalidated = (client: QueryClient, key: readonly unknown[]): boolean =>
  client.getQueryState(key)?.isInvalidated === true;

describe('command invalidation (S17-DR-010)', () => {
  it('completeStep invalidates execution summary, task view and inbox keys', async () => {
    const client = seeded();
    await invalidateAfterCommand(client, 'completeStep');
    expect(invalidated(client, KEYS.summary)).toBe(true);
    expect(invalidated(client, KEYS.otherSummary)).toBe(true);
    expect(invalidated(client, KEYS.task)).toBe(true);
    expect(invalidated(client, KEYS.inbox)).toBe(true);
    expect(invalidated(client, KEYS.library)).toBe(false);
    expect(invalidated(client, KEYS.caps)).toBe(false);
  });

  it('claimTenantAdministration invalidates the settings and the capabilities behind navigation', async () => {
    const client = seeded();
    await invalidateAfterCommand(client, 'claimTenantAdministration');
    expect(invalidated(client, KEYS.settings)).toBe(true);
    expect(invalidated(client, KEYS.caps)).toBe(true);
    // The claim bumps the policy version both installation views report.
    expect(invalidated(client, KEYS.installation)).toBe(true);
    expect(invalidated(client, KEYS.overview)).toBe(true);
    expect(invalidated(client, KEYS.summary)).toBe(false);
  });

  it('a mapping member change invalidates the mapping list, the mapping and its resolution', async () => {
    const client = seeded();
    await invalidateAfterCommand(client, 'addRoleMappingMember');
    expect(invalidated(client, KEYS.mappings)).toBe(true);
    expect(invalidated(client, KEYS.mapping)).toBe(true);
    expect(invalidated(client, KEYS.preview)).toBe(true);
    expect(invalidated(client, KEYS.settings)).toBe(false);
  });

  it('a new mapping invalidates only the mapping list', async () => {
    const client = seeded();
    await invalidateAfterCommand(client, 'createRoleMapping');
    expect(invalidated(client, KEYS.mappings)).toBe(true);
    expect(invalidated(client, KEYS.mapping)).toBe(false);
    expect(invalidated(client, KEYS.caps)).toBe(false);
  });

  it('a replay or discard invalidates the dead-letter list and the job health counts', async () => {
    for (const command of ['replayDeadLetterItem', 'discardDeadLetterItem'] as const) {
      const client = seeded();
      await invalidateAfterCommand(client, command);
      expect(invalidated(client, KEYS.deadLetters)).toBe(true);
      expect(invalidated(client, KEYS.jobHealth)).toBe(true);
      expect(invalidated(client, KEYS.overview)).toBe(true);
      expect(invalidated(client, KEYS.caps)).toBe(false);
      expect(invalidated(client, KEYS.installation)).toBe(false);
    }
  });

  it('declares only read-model names, never itself or another command', () => {
    for (const [command, queries] of Object.entries(COMMAND_INVALIDATIONS)) {
      expect(queries).not.toContain(command);
      expect(queries.every((name) => /^(get|list|preview|diff)[A-Z]/.test(name))).toBe(true);
    }
  });

  it('runs after every successful command sent through the bridge client', async () => {
    const { transport } = fakeTransport({ updateTenantSettings: okResponse({ revision: 2 }) });
    const layer = testDataLayer(transport, seeded());
    await layer.client.command(
      'updateTenantSettings',
      { patch: { orgName: 'Acme' } },
      { intentKey: newIntentKey() },
    );
    await Promise.resolve();
    expect(invalidated(layer.queryClient, KEYS.settings)).toBe(true);
    expect(invalidated(layer.queryClient, KEYS.summary)).toBe(false);
  });

  it('does not invalidate after a rejected command', async () => {
    const { transport } = fakeTransport({ updateTenantSettings: errResponse('FORBIDDEN') });
    const layer = testDataLayer(transport, seeded());
    await expect(
      layer.client.command(
        'updateTenantSettings',
        { patch: { orgName: 'Acme' } },
        { intentKey: newIntentKey() },
      ),
    ).rejects.toBeInstanceOf(PosError);
    expect(invalidated(layer.queryClient, KEYS.settings)).toBe(false);
  });
});

describe('capability refresh (S17-DR-020)', () => {
  const error = (code: 'FORBIDDEN' | 'SOD_VIOLATION' | 'DELEGATION_INVALID' | 'NOT_FOUND') =>
    new PosError({ code, message: 'x', retryable: false, correlationId: 'cor_X' });

  it.each(['FORBIDDEN', 'SOD_VIOLATION', 'DELEGATION_INVALID'] as const)(
    'refetches capabilities after %s',
    async (code) => {
      const client = seeded();
      expect(await refreshCapabilitiesAfter(client, error(code))).toBe(true);
      expect(invalidated(client, KEYS.caps)).toBe(true);
    },
  );

  it('leaves capabilities alone after other errors', async () => {
    const client = seeded();
    expect(await refreshCapabilitiesAfter(client, error('NOT_FOUND'))).toBe(false);
    expect(invalidated(client, KEYS.caps)).toBe(false);
  });

  it('is wired to every failure the bridge client reports', async () => {
    const { transport } = fakeTransport({ getSystemStatus: errResponse('FORBIDDEN') });
    const layer = testDataLayer(transport, seeded());
    await expect(layer.client.query('getSystemStatus', {})).rejects.toBeInstanceOf(PosError);
    await Promise.resolve();
    expect(invalidated(layer.queryClient, KEYS.caps)).toBe(true);
  });
});
