import { readFileSync } from 'node:fs';
import { describe, expect, expectTypeOf, it } from 'vitest';
import * as kernel from './index.js';

/** S02-DR-051 / T02-007: module code can reach the database only through transaction helpers. */
describe('kernel public surface', () => {
  it('does not export raw database access', () => {
    for (const internal of [
      'txClient',
      'txPool',
      'txTenant',
      'txContext',
      'markLocked',
      'isLocked',
      'withKernelTx',
      'withSavepoint',
      'createPools',
      'poolOptions',
      'listenerOptions',
      'openListener',
      'quoteIdent',
      'quoteTable',
      // Tenants change flag overrides only through setFeatureFlag (S02-DR-111).
      'readFlags',
      'lockOverride',
      'insertOverride',
      'updateOverride',
      'deleteOverride',
    ]) {
      expect(kernel).not.toHaveProperty(internal);
    }
  });

  it('exposes only transaction helpers, fixed readiness probes and LISTEN on Database', () => {
    expectTypeOf<keyof kernel.Database>().toEqualTypeOf<
      | 'withTenantTx'
      | 'withReadTx'
      | 'withUnboundTx'
      | 'withProvisioningTx'
      | 'ping'
      | 'migrationHead'
      | 'listen'
      | 'end'
    >();
  });

  it('publishes only the root, testing and migrate entry points', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      exports: Record<string, unknown>;
    };
    expect(Object.keys(pkg.exports)).toEqual(['.', './testing', './migrate']);
  });
});
