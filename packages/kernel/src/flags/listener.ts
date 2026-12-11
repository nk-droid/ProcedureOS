import { FLAG_KEY_PATTERN } from '@procedureos/contracts';
import type { NotificationListener } from '../db/listen.js';
import type { Database } from '../db/tx.js';
import { listenRetryDelayMs } from '../outbox/publisher.js';
import type { CachedFlagReader } from './cache.js';

/** Channel of the `kernel.feature_flags` trigger; the payload is the changed key. */
export const FLAGS_CHANNEL = 'pos_flags';

/** What the listener reports, for `pos_flag_cache_listener_up`, invalidation counts and logs. */
export type FlagListenerEvent =
  | { readonly type: 'listening'; readonly reconnected: boolean }
  /** `key` is `undefined` when the payload named no flag key and every key was evicted. */
  | { readonly type: 'changed'; readonly key: string | undefined }
  | { readonly type: 'lost'; readonly errorName: string }
  | {
      readonly type: 'connect_failed';
      readonly attempt: number;
      readonly retryInMs: number;
      readonly errorName: string;
    }
  | { readonly type: 'closed' };

export type FlagChangeListenerOptions = {
  readonly db: Pick<Database, 'listen'>;
  readonly cache: Pick<CachedFlagReader, 'invalidate'>;
  readonly onEvent?: (event: FlagListenerEvent) => void;
  /** Wait before reconnect attempt `attempt` (from 1); default {@link listenRetryDelayMs}. */
  readonly retryDelayMs?: (attempt: number) => number;
};

/**
 * Keeps the flag cache current (S02-DR-110, design §5.13): one dedicated session listens on
 * `pos_flags`, and each notification evicts its key. Every (re)connect flushes the whole cache, as
 * notifications sent while no session listened are gone; while the session is down only the 30 s
 * TTL bounds staleness (E-23) and reconnects retry with backoff.
 */
export class FlagChangeListener {
  readonly #options: FlagChangeListenerOptions;
  #session: NotificationListener | undefined;
  #attempt: Promise<void> | undefined;
  #timer: NodeJS.Timeout | undefined;
  #failures = 0;
  #listenedBefore = false;
  #closed = false;

  constructor(options: FlagChangeListenerOptions) {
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
      session = await this.#options.db.listen('app', [FLAGS_CHANNEL], {
        onNotification: (_channel, payload) => {
          // A payload of another shape names no key to trust: evict them all.
          const key = FLAG_KEY_PATTERN.test(payload) ? payload : undefined;
          this.#options.cache.invalidate(key);
          this.#emit({ type: 'changed', key });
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
    this.#options.cache.invalidate();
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
    // Shutdown ends the database, which closes the session; a pending retry never keeps the
    // process alive.
    this.#timer.unref();
  }

  #delay(attempt: number): number {
    return (this.#options.retryDelayMs ?? listenRetryDelayMs)(attempt);
  }

  #emit(event: FlagListenerEvent): void {
    this.#options.onEvent?.(event);
  }
}
