import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './config.js';

const base = {
  FORGE_APP_ID: 'ari:cloud:ecosystem::app/00000000-0000-4000-8000-000000000001',
  FORGE_ENVIRONMENT_TYPE: 'development',
  FORGE_ALLOWED_ENVIRONMENT_IDS: 'env-a, env-b',
};

describe('loadConfig', () => {
  it('parses defaults and comma lists', () => {
    const cfg = loadConfig(base);
    expect(cfg.FORGE_ALLOWED_ENVIRONMENT_IDS).toEqual(['env-a', 'env-b']);
    expect(cfg.FIT_ALGORITHMS).toEqual(['RS256']);
    expect(cfg.FIT_CLOCK_TOLERANCE_SECONDS).toBe(60);
  });

  it('rejects symmetric or none algorithms', () => {
    expect(() => loadConfig({ ...base, FIT_ALGORITHMS: 'HS256' })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, FIT_ALGORITHMS: 'none' })).toThrow(ConfigError);
  });

  it('requires at least one bound environment ID', () => {
    expect(() => loadConfig({ ...base, FORGE_ALLOWED_ENVIRONMENT_IDS: ' , ' })).toThrow(
      ConfigError,
    );
  });

  it('requires a real hash salt outside local', () => {
    expect(() => loadConfig({ ...base, POS_ENV: 'development' })).toThrow(/POS_LOG_HASH_SALT/);
  });

  it('never echoes values in errors', () => {
    let message = '';
    try {
      loadConfig({ ...base, FORGE_APP_ID: 'super-secret-looking-value' });
    } catch (error) {
      message = String(error);
    }
    expect(message).toMatch(/FORGE_APP_ID/);
    expect(message).not.toContain('super-secret-looking-value');
  });

  it('has no switch that skips FIT verification (S01-DR-045)', () => {
    const cfg = loadConfig(base) as Record<string, unknown>;
    expect(Object.keys(cfg).filter((k) => /SKIP|DISABLE|INSECURE/i.test(k))).toEqual([]);
  });
});
