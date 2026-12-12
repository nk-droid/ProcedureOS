import { Writable } from 'node:stream';
import { DENIED_LOG_FIELDS, KERNEL_LOG_FIELDS, Secret, principalHash } from '@procedureos/kernel';
import { Registry } from 'prom-client';
import { describe, expect, it } from 'vitest';
import { FORGE_TOKEN_HEADERS } from './fit/claim-paths.js';
import {
  CONTROL_PLANE_LOG_FIELDS,
  accountPseudonymizer,
  createLogger,
  processLogger,
  telemetryPseudonyms,
} from './logging.js';
import { registryRecorder } from './metrics.js';

const ACCOUNT = '5b10ac8d82e05b22cc7d4ef5';
const SALT = new Secret(new Uint8Array(32).fill(1));

function capture() {
  const lines: string[] = [];
  const sink = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      lines.push(chunk.toString('utf8'));
      callback();
    },
  });
  return { sink, logger: createLogger({ level: 'info' }, sink), text: () => lines.join('') };
}

describe('the control-plane log fields (S02-DR-120)', () => {
  it('extend the kernel allow-list without denied names', () => {
    const denied = new Set(DENIED_LOG_FIELDS.map((name) => name.toLowerCase()));
    expect(
      Object.keys(CONTROL_PLANE_LOG_FIELDS).filter((name) => denied.has(name.toLowerCase())),
    ).toEqual([]);
    expect(
      Object.keys(CONTROL_PLANE_LOG_FIELDS).filter((name) =>
        Object.hasOwn(KERNEL_LOG_FIELDS, name),
      ),
    ).toEqual([]);
  });

  it('write the control plane as the service', () => {
    const { logger, text } = capture();
    logger.info({ port: 8080 }, 'process.started');
    expect(text()).toContain('"service":"procedureos-control-plane"');
    expect(text()).toContain('"port":8080');
  });
});

describe('telemetryPseudonyms (S02-DR-121)', () => {
  it('is the kernel principal hash; accountPseudonymizer is the same function', () => {
    const pseudonyms = telemetryPseudonyms(SALT);
    const user = { type: 'USER', accountId: ACCOUNT } as const;
    expect(pseudonyms.principalHash(user)).toBe(principalHash(SALT, user));
    expect(pseudonyms.principalHash(user)).toMatch(/^[0-9a-f]{16}$/);
    expect(accountPseudonymizer).toBe(telemetryPseudonyms);
  });
});

describe('tokens and headers in logs (S15 design §5.4, S15-DR-018)', () => {
  const USER = 'user-token-canary-Qr56';
  const APP = 'system-token-canary-St78';

  it('drops token headers wherever a careless log puts them', () => {
    const { logger, text } = capture();
    const headers = {
      [FORGE_TOKEN_HEADERS.user]: `Bearer ${USER}`,
      [FORGE_TOKEN_HEADERS.app]: APP,
      authorization: `Bearer ${USER}`,
      accept: 'application/json',
    };
    logger.info({ headers }, 'test.headers');
    logger.info({ req: { headers } }, 'test.req_headers');
    logger.info({ request: { headers } }, 'test.request_headers');
    logger.info({ ...headers }, 'test.flat_headers');
    logger.info({ token: USER, accountId: ACCOUNT }, 'test.identity');
    logger.child({ correlationId: 'cor_1', headers }).info({ headers }, 'test.child_headers');
    const out = text();
    expect(out).not.toContain(USER);
    expect(out).not.toContain(APP);
    expect(out).not.toContain(ACCOUNT);
    expect(out).not.toContain('x-forge-oauth');
    expect(out).toContain('"correlationId":"cor_1"');
  });
});

describe('processLogger', () => {
  it('writes the base fields and counts dropped fields in pos_log_fields_dropped_total', async () => {
    const { sink, text } = capture();
    const metrics = new Registry();
    const logger = processLogger(
      'worker',
      { LOG_LEVEL: 'info', POS_ENV: 'dev', POS_VERSION: '1.0.0', POS_INSTANCE_ID: 'i-1' },
      registryRecorder(metrics),
      sink,
    );
    logger.info({ note: 'x', other: 1, tenantId: 't-1' }, 'test.dropped');
    expect(JSON.parse(text()) as unknown).toMatchObject({
      level: 'info',
      msg: 'test.dropped',
      service: 'procedureos-control-plane',
      role: 'worker',
      env: 'dev',
      version: '1.0.0',
      instanceId: 'i-1',
      tenantId: 't-1',
    });
    const counter = await metrics.getSingleMetric('pos_log_fields_dropped_total')?.get();
    expect(counter?.values.map((value) => value.value)).toEqual([2]);
  });
});
