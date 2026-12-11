import type { TrustedContext } from '@procedureos/contracts';

/** Flag keys (S02-DR-110), e.g. `pos.designer.aiDrafts`. */
export const FLAG_KEY_PATTERN = /^pos\.[a-z0-9]+(\.[a-zA-Z0-9]+)+$/;

/**
 * Flag values one command sees (S02-DR-110): taken once at S6, so a flag change during the command
 * never splits its behaviour.
 */
export interface FlagSnapshot {
  /** Value of a boolean flag included in the snapshot. */
  isEnabled(key: string): boolean;
}

/** Evaluates flags for a tenant: tenant row → global row → code default. T02-021 provides it. */
export interface FlagReader {
  snapshot(ctx: TrustedContext, keys: readonly string[]): Promise<FlagSnapshot>;
}

/** Snapshot for commands that read no flags. */
export const EMPTY_FLAG_SNAPSHOT: FlagSnapshot = Object.freeze({
  isEnabled: (key: string): boolean => {
    throw new RangeError(`flag ${key} is not in this snapshot`);
  },
});
