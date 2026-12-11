import { Writable } from 'node:stream';
import { Registry } from 'prom-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLogger } from '../logging.js';
import type { JobRunnerState, OutboxPublisherState } from '@procedureos/kernel';
import {
  apiReadinessChecks,
  buildAdminServer,
  readiness,
  workerReadinessChecks,
} from './admin-server.js';

const lines: string[] = [];
const logger = createLogger(
  { level: 'info' },
  new Writable({
    write(chunk: Buffer, _enc, cb) {
      lines.push(chunk.toString());
      cb();
    },
  }),
);

const state = {
  dbUp: true,
  head: '0002_kernel_audit' as string | null,
  jwks: true,
  slow: false,
};

const checks = apiReadinessChecks({
  db: {
    ping: async (pool) => {
      if (state.slow) await new Promise((r) => setTimeout(r, 200));
      if (!state.dbUp) throw new Error(`connect ECONNREFUSED ${pool}`);
    },
    migrationHead: () => Promise.resolve(state.head),
  },
  jwks: { prefetch: () => Promise.resolve(state.jwks) },
  expectedMigrationHead: '0002_kernel_audit',
});

const metrics = new Registry();
const app = buildAdminServer({ checks, metrics, logger, checkTimeoutMs: 50 });

beforeAll(async () => {
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

const ready = () => app.inject({ method: 'GET', url: '/v1/ready' });

describe('admin server (S02-DR-125, health-ready)', () => {
  it('reports ready when every check passes', async () => {
    const res = await ready();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      status: 'ready',
      checks: { db_app: 'ok', db_kernel: 'ok', migrations: 'ok', jwks: 'ok' },
    });
  });

  it('names the failing check and gives no details when the DB is down (S02-AC-044)', async () => {
    state.dbUp = false;
    try {
      const res = await ready();
      expect(res.statusCode).toBe(503);
      expect(res.json()).toMatchObject({
        status: 'not_ready',
        checks: { db_app: 'fail', db_kernel: 'fail', migrations: 'ok', jwks: 'ok' },
      });
      expect(res.body).not.toContain('ECONNREFUSED');
      expect(lines.some((l) => l.includes('"readiness.failed"') && l.includes('db_app'))).toBe(
        true,
      );
    } finally {
      state.dbUp = true;
    }
  });

  it('fails a check that exceeds its timeout', async () => {
    state.slow = true;
    try {
      expect((await ready()).json()).toMatchObject({ checks: { db_app: 'fail' } });
    } finally {
      state.slow = false;
    }
  });

  it('fails on a migration head other than the expected one, or no key set', async () => {
    state.head = '0001_kernel_bootstrap';
    state.jwks = false;
    try {
      expect((await ready()).json()).toMatchObject({
        checks: { migrations: 'fail', jwks: 'fail' },
      });
    } finally {
      state.head = '0002_kernel_audit';
      state.jwks = true;
    }
  });

  it('accepts any applied migration when no head is configured', async () => {
    const local = apiReadinessChecks({
      db: { ping: () => Promise.resolve(), migrationHead: () => Promise.resolve('0001_x') },
      jwks: { prefetch: () => Promise.resolve(true) },
      expectedMigrationHead: undefined,
    });
    expect((await readiness(local)).status).toBe('ready');
    const empty = apiReadinessChecks({
      db: { ping: () => Promise.resolve(), migrationHead: () => Promise.resolve(null) },
      jwks: { prefetch: () => Promise.resolve(true) },
      expectedMigrationHead: undefined,
    });
    expect((await readiness(empty)).checks['migrations']).toBe('fail');
  });

  it('reports the worker ready only while its job runner is running', async () => {
    const runner = { state: 'starting' as JobRunnerState };
    const worker = workerReadinessChecks({
      db: { ping: () => Promise.resolve(), migrationHead: () => Promise.resolve('0013_x') },
      runner,
      publisher: { state: 'running', heartbeatAgeMs: () => 100 },
      expectedMigrationHead: '0013_x',
    });
    expect(await readiness(worker)).toEqual({
      status: 'not_ready',
      checks: {
        db_app: 'ok',
        db_kernel: 'ok',
        migrations: 'ok',
        job_runner: 'fail',
        publisher: 'ok',
      },
    });
    runner.state = 'running';
    expect((await readiness(worker)).status).toBe('ready');
    runner.state = 'stopping';
    expect((await readiness(worker)).checks['job_runner']).toBe('fail');
  });

  it('reports the worker ready only while the publisher heartbeat is under 30 s', async () => {
    const publisher = {
      state: 'running' as OutboxPublisherState,
      age: null as number | null,
      heartbeatAgeMs() {
        return this.age;
      },
    };
    const worker = workerReadinessChecks({
      db: { ping: () => Promise.resolve(), migrationHead: () => Promise.resolve('0013_x') },
      runner: { state: 'running' },
      publisher,
      expectedMigrationHead: '0013_x',
    });
    const check = async () => (await readiness(worker)).checks['publisher'];
    expect(await check()).toBe('fail');
    publisher.age = 29_999;
    expect(await check()).toBe('ok');
    publisher.age = 30_000;
    expect(await check()).toBe('fail');
    publisher.age = 10;
    publisher.state = 'stopping';
    expect(await check()).toBe('fail');
  });

  it('serves Prometheus metrics and nothing else', async () => {
    const res = await app.inject({ method: 'GET', url: '/metrics' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/plain');
    const other = await app.inject({ method: 'GET', url: '/v1/health' });
    expect(other.statusCode).toBe(404);
    expect(other.body).toBe('');
    expect((await app.inject({ method: 'HEAD', url: '/v1/ready' })).statusCode).toBe(404);
  });
});
