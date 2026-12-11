import { z } from 'zod';
import { ENVIRONMENTS } from '@procedureos/contracts';

/**
 * Control-plane configuration (S01 bootstrap; S02 owns the full config schema from 11 Dec).
 * There is deliberately NO flag to skip FIT verification in any environment (S01-DR-045).
 */
const ASYMMETRIC_ALGORITHMS = [
  'RS256',
  'RS384',
  'RS512',
  'PS256',
  'PS384',
  'PS512',
  'ES256',
  'ES384',
  'ES512',
  'EdDSA',
] as const;

const LOCAL_HASH_SALT = 'pos-local-only-salt';

const csv = (v: string): string[] =>
  v
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

export const ConfigSchema = z
  .object({
    POS_ENV: z.enum(['local', 'development', 'staging', 'production']).default('local'),
    HOST: z.string().default('0.0.0.0'),
    PORT: z.coerce.number().int().min(1).max(65535).default(8080),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
    POS_VERSION: z.string().min(1).default('0.0.0-dev'),
    POS_BUILD_SHA: z
      .string()
      .regex(/^[0-9a-f]{40}$/, 'must be a 40-hex git SHA')
      .default('0'.repeat(40)),
    /** Forge app ARI; used as the FIT audience and the expected `app.id` claim. */
    FORGE_APP_ID: z
      .string()
      .regex(/^ari:cloud:ecosystem::app\/[0-9a-f-]{36}$/, 'must be a Forge app ARI'),
    /** Forge environment type this deployment is bound to (S01-DR-037). */
    FORGE_ENVIRONMENT_TYPE: z.enum(ENVIRONMENTS),
    /** Forge environment IDs whose FITs are accepted (S01-DR-037, S02-DR-005). */
    FORGE_ALLOWED_ENVIRONMENT_IDS: z
      .string()
      .transform(csv)
      .pipe(z.array(z.string().min(1)).min(1, 'at least one environment ID is required')),
    /** [VERIFY: SPK-01 Q05] Forge JWKS endpoint for Forge Invocation Tokens. */
    FORGE_JWKS_URL: z
      .url()
      .default('https://forge.cdn.prod.atlassian-dev.net/.well-known/jwks.json'),
    /** [VERIFY: SPK-01 Q04] FIT issuer. */
    FIT_ISSUER: z.string().min(1).default('forge/invocation-token'),
    /** [VERIFY: SPK-01 Q04] Allowed FIT signing algorithms; asymmetric only. */
    FIT_ALGORITHMS: z
      .string()
      .default('RS256')
      .transform(csv)
      .pipe(z.array(z.enum(ASYMMETRIC_ALGORITHMS)).min(1)),
    FIT_CLOCK_TOLERANCE_SECONDS: z.coerce.number().int().min(0).max(60).default(60),
    // Placeholder until SPK-01 Q04 records the real FIT lifetime [VERIFY: SPK-01 Q04].
    FIT_MAX_LIFETIME_SECONDS: z.coerce.number().int().min(60).max(86_400).default(3_600),
    /** Whole JWKS fetch, body included (S02 design §5.1). */
    JWKS_TIMEOUT_MS: z.coerce.number().int().min(100).max(10_000).default(2_000),
    /** Salt for hashing accountIds in logs (secret outside local). */
    POS_LOG_HASH_SALT: z.string().min(16).default(LOCAL_HASH_SALT),
    BODY_LIMIT_BYTES: z.coerce
      .number()
      .int()
      .min(1024)
      .max(10 * 1024 * 1024)
      .default(256 * 1024),
  })
  .superRefine((cfg, ctx) => {
    if (cfg.POS_ENV !== 'local' && cfg.POS_LOG_HASH_SALT === LOCAL_HASH_SALT) {
      ctx.addIssue({
        code: 'custom',
        path: ['POS_LOG_HASH_SALT'],
        message: 'must be set to a secret value outside local',
      });
    }
  });

export type Config = z.infer<typeof ConfigSchema>;

export class ConfigError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Invalid configuration: ${issues.join('; ')}`);
    this.name = 'ConfigError';
  }
}

/** Parses configuration; error messages name keys but never echo values. */
export function loadConfig(env: Record<string, string | undefined>): Config {
  const parsed = ConfigSchema.safeParse(env);
  if (!parsed.success) {
    throw new ConfigError(
      parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`),
    );
  }
  return parsed.data;
}
