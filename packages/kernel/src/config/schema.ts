import { Buffer } from 'node:buffer';
import { z } from 'zod';
import { zHttpsUrl } from '@procedureos/contracts';
import type { Environment } from '@procedureos/contracts';
import { Secret } from './secret.js';

/**
 * Process configuration (S02 design §4.7, S02-DR-112). One schema per process role; values come
 * from environment variables and are parsed once at startup. Secret values are wrapped in
 * {@link Secret}. Validation messages never include the offending value.
 */

export const POS_ENVS = ['local', 'dev', 'staging', 'prod'] as const;
export type PosEnv = (typeof POS_ENVS)[number];

export const POS_ROLES = ['api', 'worker', 'migrate'] as const;
export type PosRole = (typeof POS_ROLES)[number];

export const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export const DB_SSL_MODES = ['disable', 'require', 'verify-ca', 'verify-full'] as const;
export type DbSslMode = (typeof DB_SSL_MODES)[number];

/** Asymmetric JWS algorithms only; HMAC algorithms can never verify a FIT (S02-DR-002). */
export const FIT_ALGORITHMS = [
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
export type FitAlgorithm = (typeof FIT_ALGORITHMS)[number];

/** Rate-limit buckets with S02-DR-140 defaults; `RATE_LIMITS_JSON` overrides any subset. */
export const RATE_LIMIT_DEFAULTS = {
  tenantCommands: { ratePerSecond: 20, burst: 40 },
  principalCommands: { ratePerSecond: 5, burst: 10 },
  tenantQueries: { ratePerSecond: 50, burst: 100 },
  principalQueries: { ratePerSecond: 15, burst: 30 },
  agentSurfaces: { ratePerSecond: 2, burst: 5 },
  eventIngress: { ratePerSecond: 50, burst: 200 },
} as const;
export type RateLimitBucket = keyof typeof RATE_LIMIT_DEFAULTS;
export type RateLimit = { readonly ratePerSecond: number; readonly burst: number };

/** `POS_ENV` → the environment type a deployment is bound to (S02-DR-005). */
const BOUND_ENVIRONMENT: Readonly<Record<PosEnv, Environment>> = {
  local: 'development',
  dev: 'development',
  staging: 'staging',
  prod: 'production',
};

export function boundEnvironment(env: PosEnv): Environment {
  return BOUND_ENVIRONMENT[env];
}

export const LOCAL_BUILD_SHA = '0'.repeat(40);
export const LOCAL_VERSION = '0.0.0-local';

// --- field helpers ---------------------------------------------------------------------------

const int = (min: number, max: number) => z.coerce.number().int().min(min).max(max);

const ratio = () => z.coerce.number().min(0).max(1);

const pattern = (re: RegExp, max: number, message: string) =>
  z.string().max(max).regex(re, message);

const csv = <T extends z.ZodType<unknown, string>>(item: T, max: number) =>
  z
    .string()
    .max(4096)
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length > 0),
    )
    .pipe(z.array(item).min(1).max(max));

const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** Standard base64 decoding to at least `minBytes` bytes. */
const base64Bytes = (minBytes: number) =>
  z
    .string()
    .max(1024)
    .regex(BASE64, 'must be standard base64')
    .transform((v) => new Uint8Array(Buffer.from(v, 'base64')))
    .refine(
      (bytes) => bytes.length >= minBytes,
      `must decode to at least ${String(minBytes)} bytes`,
    );

const json = <T extends z.ZodType>(schema: T) =>
  z
    .string()
    .max(16_384)
    .transform((v, ctx): unknown => {
      try {
        return JSON.parse(v);
      } catch {
        ctx.addIssue({ code: 'custom', message: 'must be valid JSON' });
        return z.NEVER;
      }
    })
    .pipe(schema);

const postgresUrl = () =>
  z
    .string()
    .max(2048)
    .refine((v) => {
      if (!URL.canParse(v)) return false;
      const url = new URL(v);
      return (
        (url.protocol === 'postgres:' || url.protocol === 'postgresql:') && url.hostname !== ''
      );
    }, 'must be a postgres:// URL')
    .transform((v) => new Secret(v));

const KMS_KEY_REF =
  /^(?:arn:aws:kms:[a-z0-9-]{1,32}:\d{12}:(?:key|alias)\/[A-Za-z0-9/_-]{1,256}|alias\/[A-Za-z0-9/_-]{1,256})$/;

export const isKmsKeyRef = (ref: string): boolean => KMS_KEY_REF.test(ref);

const hmacKey = z.strictObject({
  kid: pattern(/^[A-Za-z0-9._-]+$/, 64, 'must be a key id'),
  key: base64Bytes(32),
});

const cursorHmacKeys = json(
  z
    .array(hmacKey)
    .min(1)
    .max(2)
    .refine((keys) => new Set(keys.map((k) => k.kid)).size === keys.length, 'kids must be unique'),
).transform((keys) => new Secret<readonly { kid: string; key: Uint8Array }[]>(keys));

const rateLimit = z.strictObject({
  ratePerSecond: z.number().positive().max(10_000),
  burst: z.number().int().min(1).max(100_000),
});

const rateLimitOverrides = json(
  z.strictObject({
    tenantCommands: rateLimit.optional(),
    principalCommands: rateLimit.optional(),
    tenantQueries: rateLimit.optional(),
    principalQueries: rateLimit.optional(),
    agentSurfaces: rateLimit.optional(),
    eventIngress: rateLimit.optional(),
  }),
);

// --- role schemas ----------------------------------------------------------------------------

const common = {
  POS_ENV: z.enum(POS_ENVS),
  POS_INSTANCE_ID: pattern(/^[A-Za-z0-9._-]+$/, 128, 'must be a hostname-like identifier'),
  POS_BUILD_SHA: pattern(/^[0-9a-f]{40}$/, 40, 'must be a 40-hex git SHA').optional(),
  POS_VERSION: pattern(
    /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/,
    64,
    'must be a semantic version',
  ).optional(),
  POS_EXPECTED_MIGRATION_HEAD: pattern(
    /^\d{4}_[a-z0-9_]+$/,
    100,
    'must be a migration file stem',
  ).optional(),
  LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
  DB_SSL_MODE: z.enum(DB_SSL_MODES).default('verify-full'),
  DB_CA_CERT_PATH: z.string().min(1).max(1024).optional(),
  TELEMETRY_PSEUDONYM_SALT: base64Bytes(32).transform((bytes) => new Secret(bytes)),
  OTEL_EXPORTER_OTLP_ENDPOINT: z
    .url({ protocol: /^https?$/ })
    .max(2048)
    .optional(),
  OTEL_TRACES_SAMPLER_RATIO: ratio().optional(),
};

const runtime = {
  POS_PORT: int(1, 65_535).default(8080),
  POS_ADMIN_PORT: int(1, 65_535).default(9091),
  DATABASE_URL_APP: postgresUrl(),
  DATABASE_URL_KERNEL: postgresUrl(),
  DB_POOL_APP_MAX: int(1, 100).default(10),
  DB_POOL_KERNEL_MAX: int(1, 50).default(4),
  /**
   * KMS key ARN or alias; a file path is accepted only when `POS_ENV=local`. Checked but not read:
   * there is no KMS signer yet, releases are signed with `ARTIFACT_HMAC_KEY`.
   */
  ARTIFACT_SIGNING_KEY_REF: z.string().min(1).max(1024).optional(),
};

const apiSchema = z.object({
  ...common,
  ...runtime,
  DATABASE_URL_REPLICA: postgresUrl().optional(),
  FORGE_APP_ID: pattern(
    /^ari:cloud:ecosystem::app\/[0-9a-f-]{36}$/,
    100,
    'must be a Forge app ARI',
  ),
  /** [VERIFY: SPK-01 Q04] Defaults to `FORGE_APP_ID`. */
  FORGE_APP_AUDIENCE: z.string().min(1).max(256).optional(),
  /** [VERIFY: SPK-01 Q04] */
  FORGE_FIT_ISSUER: z.string().min(1).max(256).default('forge/invocation-token'),
  /** [VERIFY: SPK-01 Q05] */
  FORGE_JWKS_URL: zHttpsUrl().default(
    'https://forge.cdn.prod.atlassian-dev.net/.well-known/jwks.json',
  ),
  /** Full environment ARIs as FITs carry them (SPK-01 Q04, 10 Dec run); bare IDs are also accepted. */
  FORGE_ALLOWED_ENVIRONMENT_IDS: csv(
    pattern(
      /^(?:ari:cloud:ecosystem::environment\/[0-9a-f-]{36}\/[0-9a-f-]{36}|[A-Za-z0-9-]{1,64})$/,
      128,
      'must be a Forge environment ARI or ID',
    ),
    50,
  ),
  /** [VERIFY: SPK-01 Q04] */
  FIT_ALLOWED_ALGS: csv(z.enum(FIT_ALGORITHMS), FIT_ALGORITHMS.length).default(['RS256']),
  /** [VERIFY: SPK-01 Q04] Placeholder until SPK-01 records the real FIT lifetime. */
  FIT_MAX_LIFETIME_SECONDS: int(60, 86_400).default(3_600),
  FIT_CLOCK_SKEW_SECONDS: int(0, 60).default(60),
  CURSOR_HMAC_KEYS: cursorHmacKeys,
  /** Signs release manifests at publication (D-08); required in staging and production. */
  ARTIFACT_HMAC_KEY: json(hmacKey)
    .transform((v) => new Secret(v))
    .optional(),
  /** Data residency recorded on tenants this deployment provisions (S03 design §3.1); required outside `local`. */
  POS_DATA_REGION: pattern(
    /^[a-z0-9]+:[a-z0-9-]{1,48}$/,
    64,
    'must be a provider:region label such as aws:us-west-2',
  ).optional(),
  RATE_LIMITS_JSON: rateLimitOverrides.optional(),
  REQUEST_MAX_BODY_BYTES: int(1024, 2 * 1024 * 1024).default(262_144),
});

const workerSchema = z.object({
  ...common,
  ...runtime,
  WORKER_CONCURRENCY: int(1, 64).default(8),
  WORKER_SHUTDOWN_GRACE_MS: int(1_000, 120_000).default(25_000),
  PUBLISHER_BATCH_SIZE: int(1, 1_000).default(100),
  PUBLISHER_POLL_MS: int(50, 60_000).default(1_000),
  AUDIT_HOT_MONTHS: int(1, 120).default(13),
  ARCHIVE_BUCKET: pattern(/^[a-z0-9][a-z0-9.-]+[a-z0-9]$/, 63, 'must be a bucket name').optional(),
  ARCHIVE_KMS_KEY_REF: pattern(KMS_KEY_REF, 600, 'must be a KMS key ARN or alias').optional(),
  // AI drafter (judge-path plan §4 B1). Without a model or a key the drafter writes skeletons.
  OLLAMA_HOST: z
    .string()
    .max(2048)
    .refine(
      (v) => URL.canParse(v) && /^https?:$/.test(new URL(v).protocol),
      'must be an http(s) URL',
    )
    .default('https://ollama.com'),
  OLLAMA_API_KEY: z
    .string()
    .min(1)
    .max(512)
    .transform((v) => new Secret(v))
    .optional(),
  OLLAMA_MODEL: pattern(/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/, 200, 'must be a model name').optional(),
  POS_AI_DAILY_CALL_CAP: int(0, 100_000).default(200),
});

const migrateSchema = z.object({
  ...common,
  DATABASE_URL_MIGRATOR: postgresUrl(),
  POS_ALLOW_CONTRACT_PHASE: pattern(/^PRG-DEC-\d{2,}$/, 32, 'must be PRG-DEC-nn').optional(),
  /** CI run or operator recorded in `kernel.schema_migrations`; defaults to the instance ID. */
  POS_APPLIED_BY: pattern(
    /^[A-Za-z0-9 ._:@/#-]+$/,
    128,
    'must be a run or operator label',
  ).optional(),
});

export const ROLE_SCHEMAS = {
  api: apiSchema,
  worker: workerSchema,
  migrate: migrateSchema,
} as const;

type Parsed<R extends PosRole> = z.output<(typeof ROLE_SCHEMAS)[R]>;

/** Validated configuration for a role; deeply frozen by the loader. */
export type ConfigFor<R extends PosRole> = Readonly<
  Omit<Parsed<R>, 'POS_BUILD_SHA' | 'POS_VERSION' | 'OTEL_TRACES_SAMPLER_RATIO'> & {
    POS_ROLE: R;
    POS_BUILD_SHA: string;
    POS_VERSION: string;
    OTEL_TRACES_SAMPLER_RATIO: number;
    /** Environment type bound from `POS_ENV` (S02-DR-005). */
    environment: Environment;
  } & (R extends 'api'
      ? {
          FORGE_APP_AUDIENCE: string;
          rateLimits: Readonly<Record<RateLimitBucket, RateLimit>>;
        }
      : unknown)
>;

export type ApiConfig = ConfigFor<'api'>;
export type WorkerConfig = ConfigFor<'worker'>;
export type MigrateConfig = ConfigFor<'migrate'>;

export type ConfigProblem = { readonly key: string; readonly reason: 'missing' | 'invalid' };

type CommonParsed = z.output<z.ZodObject<typeof common>> & {
  ARTIFACT_SIGNING_KEY_REF?: string | undefined;
  ARTIFACT_HMAC_KEY?: unknown;
  POS_DATA_REGION?: string | undefined;
};

/** Rules spanning several variables (S02 design §4.7). */
export function crossFieldProblems(role: PosRole, cfg: CommonParsed): ConfigProblem[] {
  const problems: ConfigProblem[] = [];
  const local = cfg.POS_ENV === 'local';
  if (!local) {
    if (cfg.DB_SSL_MODE === 'disable') problems.push({ key: 'DB_SSL_MODE', reason: 'invalid' });
    if (cfg.POS_BUILD_SHA === undefined) problems.push({ key: 'POS_BUILD_SHA', reason: 'missing' });
    if (cfg.POS_VERSION === undefined) problems.push({ key: 'POS_VERSION', reason: 'missing' });
    if (
      role !== 'migrate' &&
      cfg.ARTIFACT_SIGNING_KEY_REF !== undefined &&
      !isKmsKeyRef(cfg.ARTIFACT_SIGNING_KEY_REF)
    ) {
      problems.push({ key: 'ARTIFACT_SIGNING_KEY_REF', reason: 'invalid' });
    }
    // Staging and production refuse to publish an unsigned release (S09-AC-049), so an API without
    // a key would start and then fail every publication.
    if (
      role === 'api' &&
      boundEnvironment(cfg.POS_ENV) !== 'development' &&
      cfg.ARTIFACT_HMAC_KEY === undefined
    ) {
      problems.push({ key: 'ARTIFACT_HMAC_KEY', reason: 'missing' });
    }
    if (role === 'api' && cfg.POS_DATA_REGION === undefined) {
      problems.push({ key: 'POS_DATA_REGION', reason: 'missing' });
    }
  }
  if (cfg.POS_ENV === 'prod') {
    if (cfg.DB_SSL_MODE !== 'verify-full') problems.push({ key: 'DB_SSL_MODE', reason: 'invalid' });
    if (!['info', 'warn', 'error'].includes(cfg.LOG_LEVEL)) {
      problems.push({ key: 'LOG_LEVEL', reason: 'invalid' });
    }
    if (cfg.OTEL_TRACES_SAMPLER_RATIO !== undefined && cfg.OTEL_TRACES_SAMPLER_RATIO > 0.25) {
      problems.push({ key: 'OTEL_TRACES_SAMPLER_RATIO', reason: 'invalid' });
    }
  }
  return problems;
}
