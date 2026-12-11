import type * as Bridge from '@forge/bridge';

/**
 * The only module that loads `@forge/bridge` (S17-DR-003). The package connects to the Custom UI
 * host when it is evaluated and throws outside a Forge iframe, so it is imported lazily: a failure
 * becomes a `BridgeUnavailableError` that the shell can render (or, in the local harness, replace
 * with fixtures) instead of a blank page.
 */
export type ForgeBridge = typeof Bridge;

export class BridgeUnavailableError extends Error {
  constructor(cause: unknown) {
    super('The Forge Custom UI bridge is not available.', { cause });
    this.name = 'BridgeUnavailableError';
  }
}

let loading: Promise<ForgeBridge> | undefined;

export function loadForgeBridge(): Promise<ForgeBridge> {
  loading ??= import('@forge/bridge').catch((error: unknown) => {
    loading = undefined;
    throw new BridgeUnavailableError(error);
  });
  return loading;
}

/** The Forge view context [VERIFY: SPK-01 Q01] (fields read: extension.type, locale, timezone). */
export async function getForgeContext(): Promise<unknown> {
  const { view } = await loadForgeBridge();
  return view.getContext();
}
