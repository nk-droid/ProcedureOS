import net from 'node:net';
import type { HoldQuery } from '@procedureos/contracts';
import { DomainRejection } from '@procedureos/kernel';
import { describe, expect, it, vi } from 'vitest';
import { guardPort } from '../../src/modules/runtime/ports/guard-port.js';
import {
  HOLD_QUERY_CASES,
  NetworkIoError,
  assertNoNetworkIo,
  at,
  opaqueTx,
  runHoldQueryContract,
} from './contract/index.js';
import { InMemoryHoldQuery, runRuntimePortContractsOnStubs } from './stubs/index.js';

const results = await runRuntimePortContractsOnStubs();

describe('runtime port contract suites against the in-memory stubs (T10-015)', () => {
  it.each(results.map((r) => [r.id, r] as const))('%s', (_id, result) => {
    expect(result).toEqual({ id: result.id, status: 'PASSED' });
  });

  it('covers every consumed port that R1 calls', () => {
    const ports = new Set(results.map((r) => r.id.slice(0, r.id.indexOf('/'))));
    expect([...ports].sort()).toEqual([
      'evidence-gate',
      'hold-query',
      'human-task-gateway',
      'qualification-gateway',
    ]);
    for (const port of ports) expect(results.map((r) => r.id)).toContain(`${port}/no-network-io`);
  });
});

describe('assertNoNetworkIo', () => {
  it('fails a port that calls fetch inside the transaction and restores fetch', async () => {
    const originalFetch = globalThis.fetch;
    await expect(
      assertNoNetworkIo(async () => {
        await fetch('https://example.invalid/holds').catch(() => undefined);
      }),
    ).rejects.toBeInstanceOf(NetworkIoError);
    await expect(
      assertNoNetworkIo(() => {
        net.connect({ host: '127.0.0.1', port: 9 });
        return Promise.resolve();
      }),
    ).rejects.toThrow(/socket connect/);
    expect(globalThis.fetch).toBe(originalFetch);
  });

  it('fails a provider that calls out over the network', async () => {
    // Outside the trap the "network" is a local fake, so only the no-network-io case can fail.
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('[]')));
    try {
      const outcome = await runHoldQueryContract(() => {
        const inner = new InMemoryHoldQuery();
        const port: HoldQuery = {
          async activeHolds(tx, target, action, when) {
            await fetch('https://example.invalid/holds');
            return inner.activeHolds(tx, target, action, when);
          },
        };
        return Promise.resolve({
          port,
          tx: opaqueTx(),
          placeHold: (seed) => inner.placeHold(seed),
        });
      });
      expect(outcome).toHaveLength(HOLD_QUERY_CASES.length);
      expect(outcome.filter((r) => r.status === 'FAILED').map((r) => r.id)).toEqual([
        'hold-query/no-network-io',
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('guardPort (design §11 port failures)', () => {
  const failing = (error: unknown): HoldQuery => ({
    activeHolds: () => Promise.reject(error instanceof Error ? error : new Error(String(error))),
  });
  const call = (port: HoldQuery) =>
    guardPort('HoldQuery', port).activeHolds(
      opaqueTx(),
      {
        procedureId: 'prc_01JF0000000000000000000001',
        procedureVersionId: 'pv_01JF0000000000000000000001',
      },
      'STEP_COMPLETION',
      at(),
    );

  it('maps a generic error to DEPENDENCY_UNAVAILABLE and keeps the cause', async () => {
    const cause = new Error('socket hang up');
    const error: unknown = await call(failing(cause)).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE', retryable: true, cause });
  });

  it('maps a synchronous throw too', async () => {
    const port: HoldQuery = {
      activeHolds: () => {
        throw new TypeError('undefined is not a function');
      },
    };
    await expect(call(port)).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
  });

  it('keeps database contention retryable by the command bus', async () => {
    const contention = Object.assign(new Error('could not serialize access'), { code: '40001' });
    await expect(call(failing(contention))).rejects.toBe(contention);
  });

  it('keeps kernel and domain errors as they are', async () => {
    const rejection = new DomainRejection('HOLD_ACTIVE');
    await expect(call(failing(rejection))).rejects.toBe(rejection);
  });

  it('passes results and non-function members through', async () => {
    const port = new InMemoryHoldQuery();
    await expect(call(port)).resolves.toEqual([]);
  });
});
