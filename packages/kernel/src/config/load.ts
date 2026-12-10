import { hostname } from 'node:os';
import {
  LOCAL_BUILD_SHA,
  LOCAL_VERSION,
  RATE_LIMIT_DEFAULTS,
  ROLE_SCHEMAS,
  boundEnvironment,
  crossFieldProblems,
} from './schema.js';
import type { ConfigFor, ConfigProblem, PosRole } from './schema.js';
import { Secret } from './secret.js';

/** `EX_CONFIG` from sysexits(3): the process refuses to start on invalid configuration. */
export const EX_CONFIG = 78;

/** Invalid configuration. The message and `problems` name keys only, never values (S02-AC-046). */
export class ConfigError extends Error {
  readonly problems: readonly ConfigProblem[];

  constructor(problems: readonly ConfigProblem[]) {
    super(describeProblems(problems));
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

function describeProblems(problems: readonly ConfigProblem[]): string {
  const keys = (reason: ConfigProblem['reason']) =>
    problems.filter((p) => p.reason === reason).map((p) => p.key);
  const parts = [];
  const missing = keys('missing');
  const invalid = keys('invalid');
  if (missing.length > 0) parts.push(`missing ${missing.join(', ')}`);
  if (invalid.length > 0) parts.push(`invalid ${invalid.join(', ')}`);
  return `Invalid configuration: ${parts.join('; ')}`;
}

export type Env = Readonly<Record<string, string | undefined>>;

export type LoadConfigOptions = {
  /** Default for `POS_INSTANCE_ID`; the OS hostname when omitted. */
  readonly hostname?: string;
};

/**
 * Parses and freezes the configuration for `role`. Empty variables count as unset. Throws
 * {@link ConfigError} listing every missing or invalid key.
 */
export function loadConfig<R extends PosRole>(
  role: R,
  env: Env,
  options: LoadConfigOptions = {},
): ConfigFor<R> {
  const input: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && value !== '') input[key] = value;
  }
  input['POS_INSTANCE_ID'] ??= options.hostname ?? hostname();

  const problems: ConfigProblem[] = [];
  if (input['POS_ROLE'] !== undefined && input['POS_ROLE'] !== role) {
    problems.push({ key: 'POS_ROLE', reason: 'invalid' });
  }
  const parsed = ROLE_SCHEMAS[role].safeParse(input);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const key = typeof issue.path[0] === 'string' ? issue.path[0] : '(root)';
      problems.push({ key, reason: input[key] === undefined ? 'missing' : 'invalid' });
    }
  } else {
    problems.push(...crossFieldProblems(role, parsed.data));
  }
  if (problems.length > 0 || !parsed.success) throw new ConfigError(unique(problems));

  const data = parsed.data;
  const config: Record<string, unknown> = {
    ...data,
    POS_ROLE: role,
    POS_BUILD_SHA: data.POS_BUILD_SHA ?? LOCAL_BUILD_SHA,
    POS_VERSION: data.POS_VERSION ?? LOCAL_VERSION,
    OTEL_TRACES_SAMPLER_RATIO:
      data.OTEL_TRACES_SAMPLER_RATIO ?? (data.POS_ENV === 'prod' ? 0.1 : 1),
    environment: boundEnvironment(data.POS_ENV),
  };
  if ('FORGE_APP_ID' in data) {
    config['FORGE_APP_AUDIENCE'] = data.FORGE_APP_AUDIENCE ?? data.FORGE_APP_ID;
    const overrides = Object.entries(data.RATE_LIMITS_JSON ?? {}).filter(
      ([, v]) => v !== undefined,
    );
    config['rateLimits'] = { ...RATE_LIMIT_DEFAULTS, ...Object.fromEntries(overrides) };
  }
  return deepFreeze(config) as ConfigFor<R>;
}

export type ConfigExitIo = {
  readonly exit: (code: number) => never;
  readonly writeError: (text: string) => void;
};

const processIo: ConfigExitIo = {
  exit: (code) => process.exit(code),
  writeError: (text) => process.stderr.write(text),
};

/** Entry-point variant of {@link loadConfig}: on invalid configuration prints keys and exits 78. */
export function loadConfigOrExit<R extends PosRole>(
  role: R,
  env: Env,
  io: ConfigExitIo = processIo,
  options: LoadConfigOptions = {},
): ConfigFor<R> {
  try {
    return loadConfig(role, env, options);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    io.writeError(`pos ${role}: ${error.message}\n`);
    return io.exit(EX_CONFIG);
  }
}

function unique(problems: readonly ConfigProblem[]): ConfigProblem[] {
  const seen = new Set<string>();
  return problems.filter((p) => {
    const id = `${p.reason}:${p.key}`;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

function deepFreeze<T>(value: T): T {
  if (
    value === null ||
    typeof value !== 'object' ||
    value instanceof Secret ||
    ArrayBuffer.isView(value) ||
    Object.isFrozen(value)
  ) {
    return value;
  }
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}
