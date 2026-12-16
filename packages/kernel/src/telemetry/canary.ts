import { randomUUID } from 'node:crypto';

/**
 * Redaction canaries (S02-DR-122; S02-AC-019, S02-AC-039). A canary is a value tagged
 * `CANARY_<uuid>`, planted where untrusted data enters (payload fields and keys, request headers,
 * FIT-forwarded tokens, the caller's accountId); the suite then reads every sink (log lines, spans,
 * metric labels, audit, outbox and idempotency rows, jobs, dead letters) and fails on any trace of
 * one. Test support, re-exported by `@procedureos/kernel/testing`; production code never plants or
 * looks for canaries.
 *
 * Detection is case-insensitive and finds a canary whole, without its prefix, or without the
 * hyphens of its UUID; and any `CANARY_<8 hex>` text, planted here or not. Encoded or hashed forms
 * (base64, HMAC pseudonyms) are not looked for: hashing is the intended way for an identity to
 * reach telemetry (`principalHash`).
 */

export const CANARY_PREFIX = 'CANARY_';

/** A whole canary: `CANARY_` and a lower-case UUID. */
export const CANARY_PATTERN =
  /^CANARY_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Any canary-shaped text, whether this run planted it or not (matched lower-case). */
const ANY_CANARY = /canary_[0-9a-f]{8}/g;
const WHOLE_CANARY = /^canary_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;

/**
 * Where a canary was planted. `identity` canaries (an accountId) may be stored where the system
 * records who acted (audit `principal_ref`, idempotency `principal_key`); the others nowhere.
 */
export const CANARY_KINDS = ['payload', 'key', 'header', 'token', 'identity'] as const;
export type CanaryKind = (typeof CANARY_KINDS)[number];

export type PlantedCanary = {
  readonly value: string;
  readonly kind: CanaryKind;
  /** What carried it, e.g. `payload.title` or `x-forge-oauth-user`. */
  readonly where: string;
};

/** The canaries one suite planted; mint them with {@link Canaries.next}. */
export class Canaries {
  readonly #uuid: () => string;
  readonly #planted = new Map<string, PlantedCanary>();

  /** `uuid` defaults to `crypto.randomUUID`; a property test may pass a seeded source. */
  constructor(uuid: () => string = randomUUID) {
    this.#uuid = uuid;
  }

  /** A new canary, recorded as planted in `where`. */
  next(kind: CanaryKind, where: string): string {
    const uuid = this.#uuid().toLowerCase();
    const value = `${CANARY_PREFIX}${uuid}`;
    if (!CANARY_PATTERN.test(value)) throw new Error(`canary source gave a non-UUID: ${uuid}`);
    this.#planted.set(value, { value, kind, where });
    return value;
  }

  get planted(): readonly PlantedCanary[] {
    return [...this.#planted.values()];
  }

  get size(): number {
    return this.#planted.size;
  }

  /** Records the canaries `other` planted as planted here too (a suite's ledger of its runs). */
  absorb(other: Canaries): this {
    for (const canary of other.planted) this.#planted.set(canary.value, canary);
    return this;
  }

  /** The planted canary `text` names, or `undefined`. */
  lookup(text: string): PlantedCanary | undefined {
    return this.#planted.get(text);
  }
}

// --- generators --------------------------------------------------------------------------------

/** Ways a canary is carried by a string value. */
export const CANARY_TEXT_STYLES = ['exact', 'embedded', 'repeated', 'quoted', 'multiline'] as const;
export type CanaryTextStyle = (typeof CANARY_TEXT_STYLES)[number];

/** A string carrying `canary`; `embedded` and the others surround it with ordinary text. */
export function canaryText(canary: string, style: CanaryTextStyle): string {
  switch (style) {
    case 'exact':
      return canary;
    case 'embedded':
      return `Line clearance ${canary} before start`;
    case 'repeated':
      return `${canary} ${canary}`;
    case 'quoted':
      return `"${canary}"; DROP '${canary}'`;
    case 'multiline':
      return `first line\n${canary}\nlast line`;
  }
}

/** Options of {@link plantCanaries}. */
export type PlantOptions = {
  /** How each string leaf carries its canary; default `embedded`. */
  readonly style?: CanaryTextStyle | ((path: string) => CanaryTextStyle);
  /** Longest string leaf; a longer carrier keeps only the canary. Default unbounded. */
  readonly maxLength?: number;
  /** Also adds a canary-named key with a canary value to every object. Default `false`. */
  readonly extraKeys?: boolean;
};

/**
 * A copy of the JSON value `template` whose every string leaf carries a new `payload` canary
 * (recorded with its path from `root`, e.g. `payload.items[0].name`). Numbers, booleans and
 * `null` are kept; with `extraKeys`, every object also gains a `key` canary key holding a
 * `payload` canary.
 */
export function plantCanaries(
  canaries: Canaries,
  template: unknown,
  root = 'payload',
  options: PlantOptions = {},
): unknown {
  const styleOf = (path: string): CanaryTextStyle =>
    typeof options.style === 'function' ? options.style(path) : (options.style ?? 'embedded');
  const leaf = (path: string): string => {
    const canary = canaries.next('payload', path);
    const text = canaryText(canary, styleOf(path));
    return options.maxLength !== undefined && text.length > options.maxLength ? canary : text;
  };
  const walk = (value: unknown, path: string): unknown => {
    if (typeof value === 'string') return leaf(path);
    if (Array.isArray(value)) {
      return value.map((item: unknown, index) => walk(item, `${path}[${String(index)}]`));
    }
    if (typeof value !== 'object' || value === null) return value;
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) out[key] = walk(item, `${path}.${key}`);
    if (options.extraKeys === true) {
      const key = canaries.next('key', `${path}.<key>`);
      out[key] = leaf(`${path}.${key}`);
    }
    return out;
  };
  return walk(template, root);
}

/** The headers Forge forwards Atlassian tokens in (S15 design §5.4; `kernel/fit/claim-paths`). */
export const FIT_FORWARDED_TOKEN_HEADERS = ['x-forge-oauth-user', 'x-forge-oauth-system'] as const;

/** Forwarded-token headers whose bearer tokens are `token` canaries. */
export function canaryForwardedTokens(canaries: Canaries): Record<string, string> {
  return Object.fromEntries(
    FIT_FORWARDED_TOKEN_HEADERS.map((header) => [
      header,
      `Bearer ${canaries.next('token', header)}`,
    ]),
  );
}

/** An `authorization` header whose bearer token is a `token` canary (a forged FIT). */
export function canaryAuthorization(canaries: Canaries): string {
  return `Bearer ${canaries.next('token', 'authorization')}`;
}

/**
 * Request headers a client controls and a server might echo, each carrying a `header` canary.
 * `x-pos-correlation-id` is not a valid correlation ID, so the server must replace it.
 */
export const CANARY_REQUEST_HEADERS = [
  'user-agent',
  'referer',
  'cookie',
  'x-pos-correlation-id',
  'x-request-id',
  'x-forwarded-for',
  'accept-language',
  'x-canary-probe',
] as const;

/** `names` (default {@link CANARY_REQUEST_HEADERS}), each with a `header` canary. */
export function canaryHeaders(
  canaries: Canaries,
  names: readonly string[] = CANARY_REQUEST_HEADERS,
): Record<string, string> {
  return Object.fromEntries(
    names.map((name) => {
      const canary = canaries.next('header', name);
      return [name, name === 'cookie' ? `session=${canary}` : canary];
    }),
  );
}

// --- detection ---------------------------------------------------------------------------------

/** One trace of a canary in a sink. */
export type CanaryFinding = {
  readonly sink: string;
  /** The planted canary, when the trace names one this suite planted. */
  readonly canary: PlantedCanary | undefined;
  /** Up to 60 characters around the trace. */
  readonly excerpt: string;
};

const MAX_DEPTH = 32;

/**
 * Everything `value` holds, as text: JSON for plain data, plus what `JSON.stringify` leaves out
 * (an error's name, message, stack, cause and own fields; bigints; map and set entries; buffers
 * as UTF-8). Cycles and depth beyond 32 are cut, never thrown on.
 */
export function sinkText(value: unknown): string {
  const seen = new WeakSet();
  const walk = (node: unknown, depth: number): unknown => {
    if (typeof node === 'bigint') return node.toString();
    if (typeof node === 'symbol') return node.toString();
    if (typeof node === 'function') return `[function ${node.name}]`;
    if (typeof node !== 'object' || node === null) return node;
    if (seen.has(node) || depth > MAX_DEPTH) return '[cut]';
    seen.add(node);
    if (Buffer.isBuffer(node)) return node.toString('utf8');
    if (node instanceof Uint8Array) return Buffer.from(node).toString('utf8');
    if (node instanceof Date) return Number.isNaN(node.getTime()) ? 'Invalid Date' : node.toJSON();
    if (node instanceof Map) {
      return [...node.entries()].map(([k, v]) => [walk(k, depth + 1), walk(v, depth + 1)]);
    }
    if (node instanceof Set) return [...node].map((v: unknown) => walk(v, depth + 1));
    if (Array.isArray(node)) return node.map((v: unknown) => walk(v, depth + 1));
    const out: Record<string, unknown> = {};
    if (node instanceof Error) {
      out['name'] = node.name;
      out['message'] = node.message;
      out['stack'] = node.stack;
      out['cause'] = walk(node.cause, depth + 1);
    }
    for (const key of Object.keys(node)) {
      try {
        out[key] = walk((node as Record<string, unknown>)[key], depth + 1);
      } catch {
        out[key] = '[unreadable]';
      }
    }
    return out;
  };
  if (typeof value === 'string') return value;
  if (value === undefined) return '';
  return JSON.stringify(walk(value, 0));
}

function excerpt(text: string, index: number, length: number): string {
  const from = Math.max(0, index - 20);
  return text.slice(from, Math.min(text.length, index + length + 20)).replace(/\s+/g, ' ');
}

/** UUID-length windows of hex text: a canary with or without hyphens hides in one. */
const HEX_RUN = /[0-9a-f-]{32,}/g;

/** Planted canaries by their UUID, lower-case, with and without hyphens. */
function byUuid(canaries: Canaries): Map<string, PlantedCanary> {
  const index = new Map<string, PlantedCanary>();
  for (const canary of canaries.planted) {
    const uuid = canary.value.slice(CANARY_PREFIX.length).toLowerCase();
    index.set(uuid, canary);
    index.set(uuid.replaceAll('-', ''), canary);
  }
  return index;
}

/**
 * Every trace of a canary in `sinks` (name → captured content, see {@link sinkText}): each
 * planted canary's UUID with or without hyphens (anywhere, even inside a longer hex string), and
 * any `CANARY_<8 hex>` text. Linear in the text, whatever the number of canaries. `exempt(sink,
 * canary)` lets a sink hold a planted canary it may store (an `identity` canary in an audit
 * row's `principal_ref`). One finding per sink and canary.
 */
export function findCanaries(
  canaries: Canaries,
  sinks: Readonly<Record<string, unknown>>,
  exempt: (sink: string, canary: PlantedCanary) => boolean = () => false,
): CanaryFinding[] {
  const findings: CanaryFinding[] = [];
  const planted = byUuid(canaries);
  for (const [sink, content] of Object.entries(sinks)) {
    const text = sinkText(content);
    const lower = text.toLowerCase();
    const found = new Set<PlantedCanary>();
    const report = (canary: PlantedCanary, index: number, length: number) => {
      if (found.has(canary) || exempt(sink, canary)) return;
      found.add(canary);
      findings.push({ sink, canary, excerpt: excerpt(text, index, length) });
    };
    for (const run of lower.matchAll(HEX_RUN)) {
      const [hex] = run;
      for (let i = 0; i + 32 <= hex.length; i += 1) {
        for (const length of [36, 32]) {
          const canary = planted.get(hex.slice(i, i + length));
          if (canary !== undefined) report(canary, run.index + i, length);
        }
      }
    }
    // Canaries this suite did not plant.
    for (const match of lower.matchAll(ANY_CANARY)) {
      const whole = WHOLE_CANARY.exec(lower.slice(match.index))?.[0];
      const known =
        whole === undefined ? undefined : planted.get(whole.slice(CANARY_PREFIX.length));
      if (known !== undefined) continue;
      findings.push({
        sink,
        canary: undefined,
        excerpt: excerpt(text, match.index, match[0].length),
      });
    }
  }
  return findings;
}

/** A readable report of `findings`, one line each. */
export function canaryReport(findings: readonly CanaryFinding[]): string {
  return findings
    .map(({ sink, canary, excerpt: around }) => {
      const origin = canary === undefined ? 'unplanted canary' : `${canary.kind} ${canary.where}`;
      return `${sink}: ${origin} … ${around} …`;
    })
    .join('\n');
}

/** Throws, listing every trace, when {@link findCanaries} finds any. */
export function assertNoCanary(
  canaries: Canaries,
  sinks: Readonly<Record<string, unknown>>,
  exempt?: (sink: string, canary: PlantedCanary) => boolean,
): void {
  const findings = findCanaries(canaries, sinks, exempt);
  if (findings.length === 0) return;
  throw new Error(
    `${String(findings.length)} canary trace(s) escaped (S02-DR-122):\n${canaryReport(findings)}`,
  );
}
