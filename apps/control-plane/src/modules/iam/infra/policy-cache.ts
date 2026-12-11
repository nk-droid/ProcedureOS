import type { Database, NotificationListener } from '@procedureos/kernel';
import type { PolicyStore } from '../app/policy-store.js';
import { POLICY_CHANGED_CHANNEL, policyChangedTenant } from './policy-repository.js';

/** What the listener reports, for `pos_policy_cache_listener_up` and its logs. */
export type PolicyListenerEvent =
  | { readonly type: 'listening'; readonly reconnected: boolean }
  | { readonly type: 'lost'; readonly errorName: string }
  | {
      readonly type: 'connect_failed';
      readonly attempt: number;
      readonly retryInMs: number;
      readonly errorName: string;
    }
  | { readonly type: 'closed' };

export type PolicyChangeListenerOptions = {
  readonly db: Pick<Database, 'listen'>;
  readonly policies: Pick<PolicyStore, 'invalidate'>;
  readonly onEvent?: (event: PolicyListenerEvent) => void;
  /** Wait before reconnect attempt `attempt` (from 1); default {@link reconnectDelayMs}. */
  readonly retryDelayMs?: (attempt: number) => number;
};

export const MAX_RECONNECT_DELAY_MS = 30_000;

/** Full jitter over 100 ms·2^attempt, at most {@link MAX_RECONNECT_DELAY_MS}. */
export function reconnectDelayMs(attempt: number, random: () => number = Math.random): number {
  return Math.floor(random() * Math.min(MAX_RECONNECT_DELAY_MS, 100 * 2 ** attempt));
}

/**
 * Keeps the policy cache current (S03-DR-048, S03 design §5.5): one dedicated session listens on
 * `pos_policy_changed`, and each notification evicts its tenant's policy. Every (re)connect
 * flushes the whole cache, as notifications sent while no session listened are gone. While the
 * session is down only the 5 s TTL bounds what non-controlled evaluations see, and
 * `pos_policy_cache_listener_up` is 0; controlled evaluations never read the cache.
 */
export class PolicyChangeListener {
  readonly #options: PolicyChangeListenerOptions;
  #session: NotificationListener | undefined;
  #attempt: Promise<void> | undefined;
  #timer: NodeJS.Timeout | undefined;
  #failures = 0;
  #listenedBefore = false;
  #closed = false;

  constructor(options: PolicyChangeListenerOptions) {
    this.#options = options;
  }

  /** Whether a session is listening now. */
  get listening(): boolean {
    return this.#session !== undefined;
  }

  /**
   * Opens the session. Resolves after the first attempt, listening or not: a failed attempt is
   * retried in the background until it succeeds or `close()`.
   */
  start(): Promise<void> {
    if (this.#closed) return Promise.resolve();
    this.#attempt ??= this.#connect();
    return this.#attempt;
  }

  /** Stops listening and retrying; idempotent. */
  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    clearTimeout(this.#timer);
    // An attempt in flight sees `#closed` and closes what it opened.
    await this.#attempt;
    const session = this.#session;
    this.#session = undefined;
    await session?.close();
    this.#emit({ type: 'closed' });
  }

  async #connect(): Promise<void> {
    let session: NotificationListener;
    try {
      session = await this.#options.db.listen('app', [POLICY_CHANGED_CHANNEL], {
        onNotification: (_channel, payload) => {
          // A payload of another shape names no tenant to trust: drop them all.
          this.#options.policies.invalidate(policyChangedTenant(payload) ?? undefined);
        },
        onLost: (error) => {
          this.#lost(error);
        },
      });
    } catch (error) {
      if (this.#closed) return;
      this.#failures += 1;
      const retryInMs = this.#delay(this.#failures);
      this.#emit({
        type: 'connect_failed',
        attempt: this.#failures,
        retryInMs,
        errorName: error instanceof Error ? error.name : 'unknown',
      });
      this.#retryIn(retryInMs);
      return;
    }
    if (this.#closed) {
      await session.close();
      return;
    }
    this.#session = session;
    this.#failures = 0;
    // Notifications sent before this session listened are gone.
    this.#options.policies.invalidate();
    this.#emit({ type: 'listening', reconnected: this.#listenedBefore });
    this.#listenedBefore = true;
  }

  #lost(error: Error): void {
    this.#session = undefined;
    if (this.#closed) return;
    this.#emit({ type: 'lost', errorName: error.name });
    this.#retryIn(this.#delay(1));
  }

  #retryIn(ms: number): void {
    this.#timer = setTimeout(() => {
      this.#attempt = this.#connect();
    }, ms);
    // Shutdown calls close(); a pending retry alone never keeps the process alive.
    this.#timer.unref();
  }

  #delay(attempt: number): number {
    return (this.#options.retryDelayMs ?? reconnectDelayMs)(attempt);
  }

  #emit(event: PolicyListenerEvent): void {
    this.#options.onEvent?.(event);
  }
}
