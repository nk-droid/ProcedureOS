import type { ContextSnapshot, TrustedContext } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import type { RunContextRequest } from '../modules/runtime/services/checkpoint.js';
import { runtimeContextPort } from './runtime.js';

/** IF-14 on first need: the port registers the pinned version's contract before resolving. */

const ctx = {
  principal: { type: 'USER', accountId: 'acc-1' },
  tenantId: 'tnt_01JF0000000000000000000000',
} as unknown as TrustedContext;
const req: RunContextRequest = {
  runId: 'run_01JF0000000000000000000000',
  procedureVersionId: 'pv_01JF0000000000000000000000',
  contractRef: 'context-contract:manufacturing.scoped-supplier-qualification@1.0.0',
  kind: 'RUN_START',
  linkedIssueId: '66406',
  qualificationScopeVersionId: null,
  scopeHash: null,
  dataOrigin: 'LIVE',
  inputs: {},
};
const snapshot = { snapshotId: 'css_1' } as unknown as ContextSnapshot;

describe('runtimeContextPort', () => {
  it('registers the declared contract before the first resolution', async () => {
    const order: string[] = [];
    const port = runtimeContextPort(
      {
        resolve: (_ctx, r) => {
          order.push(`resolve ${r.contractRef}`);
          return Promise.resolve(snapshot);
        },
      },
      undefined,
      {
        ensure: (_ctx, r) => {
          order.push(`ensure ${r.procedureVersionId}`);
          return Promise.resolve();
        },
      },
    );
    expect(await port.resolveForRun(ctx, req)).toBe(snapshot);
    expect(order).toEqual([`ensure ${req.procedureVersionId}`, `resolve ${req.contractRef}`]);
  });

  it('does not resolve when registration fails, logs it, and the checkpoint fails closed', async () => {
    let resolved = false;
    const warnings: { fields: Readonly<Record<string, unknown>>; message: string }[] = [];
    const port = runtimeContextPort(
      {
        resolve: () => {
          resolved = true;
          return Promise.resolve(snapshot);
        },
      },
      undefined,
      { ensure: () => Promise.reject(new Error('contract invalid')) },
      {
        warn: (fields, message) => {
          warnings.push({ fields, message });
        },
      },
    );
    await expect(port.resolveForRun(ctx, req)).rejects.toThrow('contract invalid');
    expect(resolved).toBe(false);
    // The failure is logged by class and code, never by message (it may carry source data).
    expect(warnings).toEqual([
      {
        fields: { runId: req.runId, checkpoint: req.kind, errorName: 'Error' },
        message: 'runtime.context_resolution_failed',
      },
    ]);
  });
});
