import type { CanonicalKey, TrustedContext } from '@procedureos/contracts';

/**
 * What the current viewer may see, re-checked as the viewer at read time (S05-DR-123, CDR-014).
 * `UNAVAILABLE` means the check could not run; callers fail closed and treat it as hidden.
 */
export type ViewerVisibility = 'VISIBLE' | 'HIDDEN' | 'UNAVAILABLE';

export type ViewerObject = {
  readonly visibility: ViewerVisibility;
  /** From the viewer's own re-check response, never from a cache older than the TTL. */
  readonly displayKey?: string;
  readonly title?: string;
  readonly url?: string;
};

export type ViewerAccess = {
  /** Source level: e.g. Browse on every bound project, as the viewer. Keyed by source key. */
  sources(
    ctx: TrustedContext,
    sources: readonly { readonly sourceKey: string; readonly projectIds: readonly string[] }[],
  ): Promise<Readonly<Record<string, ViewerVisibility>>>;
  /** Object level, batched by the implementation. Keyed by object key. */
  objects(
    ctx: TrustedContext,
    objectKeys: readonly CanonicalKey[],
  ): Promise<Readonly<Record<string, ViewerObject>>>;
};
