import { Buffer } from 'node:buffer';
import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { ConfigError, EX_CONFIG, loadConfig, loadConfigOrExit } from './load.js';
import type { Env } from './load.js';
import { RATE_LIMIT_DEFAULTS, boundEnvironment } from './schema.js';
import { isSecret } from './secret.js';

const CANARY = 'c4n4ry';
const key32 = (fill: number) => Buffer.alloc(32, fill).toString('base64');

const LOCAL_BASE: Env = {
  POS_ENV: 'local',
  TELEMETRY_PSEUDONYM_SALT: key32(1),
};

const LOCAL_API: Env = {
  ...LOCAL_BASE,
  DATABASE_URL_APP: `postgres://pos_app:${CANARY}-app@localhost:5432/procedureos`,
  DATABASE_URL_KERNEL: `postgres://pos_kernel:${CANARY}-kernel@localhost:5432/procedureos`,
  FORGE_APP_ID: 'ari:cloud:ecosystem::app/00000000-0000-4000-8000-000000000000',
  FORGE_ALLOWED_ENVIRONMENT_IDS: 'env-1, env-2',
  CURSOR_HMAC_KEYS: JSON.stringify([{ kid: 'k1', key: key32(2) }]),
};

const PROD_API: Env = {
  ...LOCAL_API,
  POS_ENV: 'prod',
  POS_BUILD_SHA: 'a'.repeat(40),
  POS_VERSION: '1.2.3',
  ARTIFACT_SIGNING_KEY_REF: 'alias/pos-artifacts',
  ARTIFACT_HMAC_KEY: JSON.stringify({ kid: 'release-1', key: key32(3) }),
  POS_DATA_REGION: 'aws:us-west-2',
};

const problemsOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    if (error instanceof ConfigError) return error.problems;
    throw error;
  }
  throw new Error('expected a ConfigError');
};

const opts = { hostname: 'test-host' };

describe('loadConfig', () => {
  it('parses a local api configuration with defaults', () => {
    const cfg = loadConfig('api', LOCAL_API, opts);
    expect(cfg).toMatchObject({
      POS_ROLE: 'api',
      POS_ENV: 'local',
      environment: 'development',
      POS_INSTANCE_ID: 'test-host',
      POS_PORT: 8080,
      POS_ADMIN_PORT: 9091,
      LOG_LEVEL: 'info',
      DB_SSL_MODE: 'verify-full',
      DB_POOL_APP_MAX: 10,
      DB_POOL_KERNEL_MAX: 4,
      FORGE_APP_AUDIENCE: LOCAL_API['FORGE_APP_ID'],
      FORGE_FIT_ISSUER: 'forge/invocation-token',
      FORGE_ALLOWED_ENVIRONMENT_IDS: ['env-1', 'env-2'],
      FIT_ALLOWED_ALGS: ['RS256'],
      FIT_CLOCK_SKEW_SECONDS: 60,
      REQUEST_MAX_BODY_BYTES: 262_144,
      OTEL_TRACES_SAMPLER_RATIO: 1,
      POS_BUILD_SHA: '0'.repeat(40),
      POS_VERSION: '0.0.0-local',
      rateLimits: RATE_LIMIT_DEFAULTS,
    });
    expect(cfg.DATABASE_URL_APP.reveal()).toContain(`${CANARY}-app`);
    expect(cfg.CURSOR_HMAC_KEYS.reveal()[0]?.key).toHaveLength(32);
    expect(cfg.TELEMETRY_PSEUDONYM_SALT.reveal()).toHaveLength(32);
  });

  it('returns a deeply frozen object whose dumps never contain secrets', () => {
    const cfg = loadConfig('api', LOCAL_API, opts);
    expect(Object.isFrozen(cfg)).toBe(true);
    expect(Object.isFrozen(cfg.FORGE_ALLOWED_ENVIRONMENT_IDS)).toBe(true);
    expect(Object.isFrozen(cfg.rateLimits)).toBe(true);
    expect(isSecret(cfg.DATABASE_URL_KERNEL)).toBe(true);
    for (const dump of [JSON.stringify(cfg), inspect(cfg, { depth: 10 })]) {
      expect(dump).not.toContain(CANARY);
      expect(dump).not.toContain(key32(2));
    }
  });

  it('parses worker and migrate roles with their own required keys', () => {
    const worker = loadConfig(
      'worker',
      {
        ...LOCAL_BASE,
        DATABASE_URL_APP: 'postgres://h/db',
        DATABASE_URL_KERNEL: 'postgres://h/db',
      },
      opts,
    );
    expect(worker).toMatchObject({
      POS_ROLE: 'worker',
      WORKER_CONCURRENCY: 8,
      WORKER_SHUTDOWN_GRACE_MS: 25_000,
      PUBLISHER_BATCH_SIZE: 100,
      PUBLISHER_POLL_MS: 1_000,
      AUDIT_HOT_MONTHS: 13,
      OLLAMA_HOST: 'https://ollama.com',
      POS_AI_DAILY_CALL_CAP: 200,
    });
    expect(worker).not.toHaveProperty('rateLimits');
    expect(worker.OLLAMA_API_KEY).toBeUndefined();
    const drafting = loadConfig(
      'worker',
      {
        ...LOCAL_BASE,
        DATABASE_URL_APP: 'postgres://h/db',
        DATABASE_URL_KERNEL: 'postgres://h/db',
        OLLAMA_HOST: 'http://localhost:11434',
        OLLAMA_API_KEY: 'k-not-a-real-key',
        OLLAMA_MODEL: 'gpt-oss:120b',
        POS_AI_DAILY_CALL_CAP: '5',
      },
      opts,
    );
    expect(drafting.OLLAMA_MODEL).toBe('gpt-oss:120b');
    expect(drafting.POS_AI_DAILY_CALL_CAP).toBe(5);
    expect(drafting.OLLAMA_API_KEY?.reveal()).toBe('k-not-a-real-key');
    expect(JSON.stringify(drafting)).not.toContain('k-not-a-real-key');
    const migrate = loadConfig(
      'migrate',
      { ...LOCAL_BASE, DATABASE_URL_MIGRATOR: 'postgresql://h/db' },
      opts,
    );
    expect(migrate.POS_ROLE).toBe('migrate');
    expect(migrate).not.toHaveProperty('DATABASE_URL_APP');
    const labelled = loadConfig(
      'migrate',
      { ...LOCAL_BASE, DATABASE_URL_MIGRATOR: 'postgres://h/db', POS_APPLIED_BY: 'ci run #42' },
      opts,
    );
    expect(labelled.POS_APPLIED_BY).toBe('ci run #42');
  });

  it('lists missing keys, treating empty values as missing', () => {
    expect(problemsOf(() => loadConfig('api', { ...LOCAL_API, FORGE_APP_ID: '' }, opts))).toEqual([
      { key: 'FORGE_APP_ID', reason: 'missing' },
    ]);
    expect(problemsOf(() => loadConfig('migrate', LOCAL_BASE, opts))).toEqual([
      { key: 'DATABASE_URL_MIGRATOR', reason: 'missing' },
    ]);
    expect(problemsOf(() => loadConfig('worker', {}, opts)).map((p) => p.key)).toEqual(
      expect.arrayContaining(['POS_ENV', 'TELEMETRY_PSEUDONYM_SALT', 'DATABASE_URL_APP']),
    );
  });

  it('names malformed keys without echoing their values', () => {
    const env = {
      ...LOCAL_API,
      DATABASE_URL_APP: `mysql://${CANARY}@localhost/db`,
      POS_PORT: CANARY,
      CURSOR_HMAC_KEYS: `[${CANARY}`,
    };
    let caught: unknown;
    try {
      loadConfig('api', env, opts);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ConfigError);
    const error = caught as ConfigError;
    expect(error.problems.map((p) => p.key).sort()).toEqual([
      'CURSOR_HMAC_KEYS',
      'DATABASE_URL_APP',
      'POS_PORT',
    ]);
    expect(error.message).toMatch(/^Invalid configuration: invalid /);
    expect(`${error.message} ${error.stack ?? ''} ${inspect(error)}`).not.toContain(CANARY);
  });

  it('rejects a POS_ROLE that disagrees with the entry point', () => {
    expect(problemsOf(() => loadConfig('api', { ...LOCAL_API, POS_ROLE: 'worker' }, opts))).toEqual(
      [{ key: 'POS_ROLE', reason: 'invalid' }],
    );
    expect(loadConfig('api', { ...LOCAL_API, POS_ROLE: 'api' }, opts).POS_ROLE).toBe('api');
  });

  it('validates cursor keys', () => {
    const keys = (value: unknown) =>
      problemsOf(() =>
        loadConfig('api', { ...LOCAL_API, CURSOR_HMAC_KEYS: JSON.stringify(value) }, opts),
      );
    const invalid = [{ key: 'CURSOR_HMAC_KEYS', reason: 'invalid' }];
    expect(keys([])).toEqual(invalid);
    expect(keys([{ kid: 'a', key: Buffer.alloc(31).toString('base64') }])).toEqual(invalid);
    expect(keys(['a', 'b', 'c'].map((kid) => ({ kid, key: key32(3) })))).toEqual(invalid);
    expect(keys(['a', 'a'].map((kid) => ({ kid, key: key32(3) })))).toEqual(invalid);
    expect(keys([{ kid: 'a', key: key32(3), extra: true }])).toEqual(invalid);
    const two = ['new', 'old'].map((kid, i) => ({ kid, key: key32(i) }));
    const cfg = loadConfig('api', { ...LOCAL_API, CURSOR_HMAC_KEYS: JSON.stringify(two) }, opts);
    expect(cfg.CURSOR_HMAC_KEYS.reveal().map((k) => k.kid)).toEqual(['new', 'old']);
  });

  it('requires a 32-byte base64 pseudonym salt', () => {
    for (const salt of [Buffer.alloc(16).toString('base64'), 'not base64!']) {
      expect(
        problemsOf(() => loadConfig('api', { ...LOCAL_API, TELEMETRY_PSEUDONYM_SALT: salt }, opts)),
      ).toEqual([{ key: 'TELEMETRY_PSEUDONYM_SALT', reason: 'invalid' }]);
    }
  });

  it('merges rate-limit overrides over the defaults', () => {
    const override = JSON.stringify({ tenantCommands: { ratePerSecond: 40, burst: 80 } });
    const cfg = loadConfig('api', { ...LOCAL_API, RATE_LIMITS_JSON: override }, opts);
    expect(cfg.rateLimits).toEqual({
      ...RATE_LIMIT_DEFAULTS,
      tenantCommands: { ratePerSecond: 40, burst: 80 },
    });
    expect(
      problemsOf(() =>
        loadConfig('api', { ...LOCAL_API, RATE_LIMITS_JSON: '{"unknown":{}}' }, opts),
      ),
    ).toEqual([{ key: 'RATE_LIMITS_JSON', reason: 'invalid' }]);
  });

  it('accepts Forge environment ARIs as FITs carry them and rejects other values', () => {
    const ari =
      'ari:cloud:ecosystem::environment/00000000-0000-4000-8000-000000000001/11111111-1111-4111-8111-111111111111';
    expect(
      loadConfig('api', { ...LOCAL_API, FORGE_ALLOWED_ENVIRONMENT_IDS: `${ari},env-1` }, opts)
        .FORGE_ALLOWED_ENVIRONMENT_IDS,
    ).toEqual([ari, 'env-1']);
    expect(
      problemsOf(() =>
        loadConfig(
          'api',
          { ...LOCAL_API, FORGE_ALLOWED_ENVIRONMENT_IDS: 'ari:cloud:ecosystem::app/x' },
          opts,
        ),
      ),
    ).toEqual([{ key: 'FORGE_ALLOWED_ENVIRONMENT_IDS', reason: 'invalid' }]);
  });

  it('only accepts asymmetric FIT algorithms and https JWKS URLs', () => {
    expect(
      problemsOf(() => loadConfig('api', { ...LOCAL_API, FIT_ALLOWED_ALGS: 'RS256,HS256' }, opts)),
    ).toEqual([{ key: 'FIT_ALLOWED_ALGS', reason: 'invalid' }]);
    expect(
      problemsOf(() =>
        loadConfig('api', { ...LOCAL_API, FORGE_JWKS_URL: 'http://example.com/jwks' }, opts),
      ),
    ).toEqual([{ key: 'FORGE_JWKS_URL', reason: 'invalid' }]);
  });
});

describe('environment rules', () => {
  it('binds POS_ENV to the environment type', () => {
    expect(boundEnvironment('local')).toBe('development');
    expect(boundEnvironment('dev')).toBe('development');
    expect(boundEnvironment('staging')).toBe('staging');
    expect(boundEnvironment('prod')).toBe('production');
  });

  it('accepts a complete prod configuration with prod defaults', () => {
    const cfg = loadConfig('api', PROD_API, opts);
    expect(cfg.environment).toBe('production');
    expect(cfg.OTEL_TRACES_SAMPLER_RATIO).toBe(0.1);
  });

  it('allows DB_SSL_MODE=disable only locally', () => {
    expect(loadConfig('api', { ...LOCAL_API, DB_SSL_MODE: 'disable' }, opts).DB_SSL_MODE).toBe(
      'disable',
    );
    const dev = { ...PROD_API, POS_ENV: 'dev', DB_SSL_MODE: 'disable' };
    expect(problemsOf(() => loadConfig('api', dev, opts))).toEqual([
      { key: 'DB_SSL_MODE', reason: 'invalid' },
    ]);
    expect(loadConfig('api', { ...dev, DB_SSL_MODE: 'require' }, opts).DB_SSL_MODE).toBe('require');
  });

  it('enforces prod constraints', () => {
    const prod = (extra: Env) =>
      problemsOf(() => loadConfig('api', { ...PROD_API, ...extra }, opts));
    expect(prod({ DB_SSL_MODE: 'require' })).toEqual([{ key: 'DB_SSL_MODE', reason: 'invalid' }]);
    expect(prod({ DB_SSL_MODE: 'disable' })).toEqual([{ key: 'DB_SSL_MODE', reason: 'invalid' }]);
    expect(prod({ LOG_LEVEL: 'debug' })).toEqual([{ key: 'LOG_LEVEL', reason: 'invalid' }]);
    expect(prod({ OTEL_TRACES_SAMPLER_RATIO: '0.5' })).toEqual([
      { key: 'OTEL_TRACES_SAMPLER_RATIO', reason: 'invalid' },
    ]);
  });

  it('requires build identity, a data region and, past dev, a release signing key', () => {
    const staging: Env = { ...LOCAL_API, POS_ENV: 'staging' };
    expect(problemsOf(() => loadConfig('api', staging, opts))).toEqual([
      { key: 'POS_BUILD_SHA', reason: 'missing' },
      { key: 'POS_VERSION', reason: 'missing' },
      { key: 'ARTIFACT_HMAC_KEY', reason: 'missing' },
      { key: 'POS_DATA_REGION', reason: 'missing' },
    ]);
    expect(
      problemsOf(() =>
        loadConfig('api', { ...PROD_API, ARTIFACT_SIGNING_KEY_REF: '/keys/local.key' }, opts),
      ),
    ).toEqual([{ key: 'ARTIFACT_SIGNING_KEY_REF', reason: 'invalid' }]);
    expect(loadConfig('api', PROD_API, opts).ARTIFACT_HMAC_KEY?.reveal().kid).toBe('release-1');
    const short = JSON.stringify({ kid: 'release-1', key: 'c2hvcnQ=' });
    expect(
      problemsOf(() => loadConfig('api', { ...PROD_API, ARTIFACT_HMAC_KEY: short }, opts)),
    ).toEqual([{ key: 'ARTIFACT_HMAC_KEY', reason: 'invalid' }]);
    const unsigned = Object.fromEntries(
      Object.entries(PROD_API).filter(([key]) => key !== 'ARTIFACT_SIGNING_KEY_REF'),
    );
    expect(loadConfig('api', unsigned, opts).ARTIFACT_SIGNING_KEY_REF).toBeUndefined();
    const local = loadConfig('api', { ...LOCAL_API, ARTIFACT_SIGNING_KEY_REF: '/keys/a' }, opts);
    expect(local.ARTIFACT_SIGNING_KEY_REF).toBe('/keys/a');
    expect(
      problemsOf(() => loadConfig('api', { ...LOCAL_API, POS_DATA_REGION: 'US West' }, opts)),
    ).toEqual([{ key: 'POS_DATA_REGION', reason: 'invalid' }]);
    const migrate = { ...LOCAL_BASE, POS_ENV: 'staging', DATABASE_URL_MIGRATOR: 'postgres://h/d' };
    expect(problemsOf(() => loadConfig('migrate', migrate, opts)).map((p) => p.key)).toEqual([
      'POS_BUILD_SHA',
      'POS_VERSION',
    ]);
  });
});

describe('loadConfigOrExit', () => {
  class Exit extends Error {
    constructor(readonly code: number) {
      super(`exit ${String(code)}`);
    }
  }

  const capture = () => {
    const lines: string[] = [];
    const io = {
      exit: (code: number): never => {
        throw new Exit(code);
      },
      writeError: (text: string) => {
        lines.push(text);
      },
    };
    return { io, lines };
  };

  it('exits 78 listing key names only (S02-AC-046)', () => {
    const { io, lines } = capture();
    const env = { ...LOCAL_API, DATABASE_URL_KERNEL: undefined, POS_PORT: CANARY };
    expect(() => loadConfigOrExit('api', env, io, opts)).toThrow(new Exit(EX_CONFIG));
    expect(lines).toEqual([
      'pos api: Invalid configuration: missing DATABASE_URL_KERNEL; invalid POS_PORT\n',
    ]);
    expect(lines.join('')).not.toContain(CANARY);
  });

  it('returns the configuration when valid', () => {
    const { io, lines } = capture();
    expect(loadConfigOrExit('api', LOCAL_API, io, opts).POS_ROLE).toBe('api');
    expect(lines).toEqual([]);
  });
});
