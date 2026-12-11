/**
 * Client-supplied identity fields (S02-DR-008). Identity comes only from the verified FIT and
 * server-side registries, so these names are removed from the envelope top level and from the top
 * level of `payload`/`params` before validation.
 */
export const CLIENT_IDENTITY_FIELDS = [
  'tenantId',
  'accountId',
  'cloudId',
  'installationId',
  'principal',
  'roles',
  'permissions',
  'environment',
] as const;
export type ClientIdentityField = (typeof CLIENT_IDENTITY_FIELDS)[number];

const IDENTITY = new Set<string>(CLIENT_IDENTITY_FIELDS);

export type StripIdentityOptions = {
  /** `payload` for commands, `params` for queries. */
  readonly bodyKey: 'payload' | 'params';
  /**
   * Body fields the command or query schema declares (e.g. an assignee `accountId`). Kept in the
   * body and never read as the caller's identity. Does not apply to the envelope top level.
   */
  readonly allowList?: readonly string[];
};

export type StripIdentityResult = {
  readonly envelope: unknown;
  /** Removed field paths, e.g. `tenantId`, `payload.accountId`. Names only, never values. */
  readonly stripped: readonly string[];
};

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function strip(
  source: Record<string, unknown>,
  prefix: string,
  keep: ReadonlySet<string>,
  stripped: string[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (IDENTITY.has(key) && !keep.has(key)) {
      stripped.push(prefix + key);
    } else if (key === '__proto__') {
      // Plain assignment would replace the copy's prototype; the body guard rejects this key.
      Object.defineProperty(out, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    } else {
      out[key] = value;
    }
  }
  return out;
}

/** Returns a copy without client identity fields; the input is not modified. */
export function stripClientIdentityFields(
  envelope: unknown,
  options: StripIdentityOptions,
): StripIdentityResult {
  if (!isPlainObject(envelope)) return { envelope, stripped: [] };
  const stripped: string[] = [];
  const top = strip(envelope, '', new Set(), stripped);
  const body = top[options.bodyKey];
  if (isPlainObject(body)) {
    top[options.bodyKey] = strip(
      body,
      `${options.bodyKey}.`,
      new Set(options.allowList ?? []),
      stripped,
    );
  }
  return { envelope: top, stripped };
}
