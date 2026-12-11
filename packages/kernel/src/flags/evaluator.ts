import type { FlagSource, FlagValue, Instant, PrefixedId, TenantId } from '@procedureos/contracts';
import type { FlagDefinition } from './define-flag.js';

/** One `kernel.feature_flags` row: a tenant's override, or the global value (`tenantId: null`). */
export type StoredFlag = {
  readonly id: PrefixedId<'ffl'>;
  readonly key: string;
  readonly tenantId: TenantId | null;
  readonly value: FlagValue;
  readonly revision: number;
  readonly expiresAt: Instant | null;
};

/** The stored rows of one key that a tenant sees. */
export type FlagRows = {
  readonly tenant: StoredFlag | null;
  readonly global: StoredFlag | null;
};

export const NO_FLAG_ROWS: FlagRows = Object.freeze({ tenant: null, global: null });

/** One key's rows among rows read for several keys. */
export function flagRowsOf(stored: readonly StoredFlag[], key: string): FlagRows {
  const own = stored.filter((row) => row.key === key);
  return {
    tenant: own.find((row) => row.tenantId !== null) ?? null,
    global: own.find((row) => row.tenantId === null) ?? null,
  };
}

export type FlagEvaluation = {
  readonly value: FlagValue;
  readonly source: FlagSource;
  /** The definition or a stored row had expired: count `pos_flag_expired_total{key}`. */
  readonly expired: boolean;
};

const reached = (at: Instant, now: Instant): boolean => Date.parse(at) <= Date.parse(now);

/** Whether a stored value still fits the definition (a variant may have been removed from code). */
function fits(definition: FlagDefinition, value: FlagValue): boolean {
  switch (value.type) {
    case 'boolean':
      return definition.type === 'boolean';
    case 'variant':
      return definition.type === 'variant' && definition.variants.includes(value.variant);
  }
}

/**
 * The effective value of one flag for one tenant at `now` (S02-DR-110, design §5.13): the tenant's
 * override, else the global row, else the code default. A row past its `expiresAt` is skipped; a
 * definition past its `expiresAt` evaluates to the default whatever is stored. A stored value that
 * no longer fits the definition is skipped as well.
 */
export function evaluateFlag(
  definition: FlagDefinition,
  rows: FlagRows,
  now: Instant,
): FlagEvaluation {
  if (definition.expiresAt !== undefined && reached(definition.expiresAt, now)) {
    return { value: definition.default, source: 'DEFAULT', expired: true };
  }
  let expired = false;
  const candidates: readonly [StoredFlag | null, FlagSource][] = [
    [rows.tenant, 'TENANT'],
    [rows.global, 'GLOBAL'],
  ];
  for (const [row, source] of candidates) {
    if (row === null) continue;
    if (row.expiresAt !== null && reached(row.expiresAt, now)) {
      expired = true;
      continue;
    }
    if (fits(definition, row.value)) return { value: row.value, source, expired };
  }
  return { value: definition.default, source: 'DEFAULT', expired };
}
