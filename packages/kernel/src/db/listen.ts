import pg from 'pg';
import { KernelInvariantError } from '../errors/invariant.js';
import { KernelError } from '../errors/kernel-error.js';

/** `LISTEN` takes an identifier, not a parameter: channels are plain lower-case identifiers. */
const CHANNEL_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

export type NotificationHandlers = {
  /** One `NOTIFY` on a listened channel, delivered on commit and in commit order. */
  readonly onNotification: (channel: string, payload: string) => void;
  /**
   * The connection was lost: nothing more arrives on it, and notifications sent meanwhile are
   * gone. Called at most once and never after `close()`; the caller listens again.
   */
  readonly onLost: (error: Error) => void;
};

/** An open LISTEN session on its own connection (see `Database.listen`). */
export interface NotificationListener {
  /** Ends the session; idempotent, and `onLost` is not called for it. */
  close(): Promise<void>;
}

/**
 * Connects and listens on `channels`. Resolves once every `LISTEN` is active, so a notification
 * committed afterwards is delivered; fails with `DEPENDENCY_UNAVAILABLE` when that cannot happen.
 * The session is in `sessions` from then until it ends, by `close()` or by loss.
 */
export async function openListener(
  config: pg.ClientConfig,
  channels: readonly string[],
  handlers: NotificationHandlers,
  sessions: Set<NotificationListener>,
): Promise<NotificationListener> {
  if (channels.length === 0 || !channels.every((channel) => CHANNEL_NAME.test(channel))) {
    throw new KernelInvariantError(
      'db.listen_channel',
      'LISTEN needs at least one channel, each a lower-case identifier',
    );
  }
  const client = new pg.Client(config);
  let open = true;
  let listening = false;
  let ending: Promise<void> | undefined;
  const end = (): Promise<void> => (ending ??= client.end().catch(() => undefined));
  const listener: NotificationListener = {
    close: async () => {
      finish();
      await end();
    },
  };
  function finish(): boolean {
    if (!open) return false;
    open = false;
    sessions.delete(listener);
    return true;
  }
  const lost = (error: Error) => {
    // While opening, `connect` or `LISTEN` rejects instead.
    if (!listening || !finish()) return;
    void end();
    handlers.onLost(error);
  };
  // Unhandled, a socket error on the client would crash the process.
  client.on('error', lost);
  client.on('end', () => {
    lost(new Error('LISTEN connection ended'));
  });
  client.on('notification', (message) => {
    if (open) handlers.onNotification(message.channel, message.payload ?? '');
  });

  try {
    await client.connect();
    // One simple-protocol round trip: every channel is active once it returns.
    await client.query(channels.map((channel) => `LISTEN ${channel}`).join('; '));
  } catch (cause) {
    finish();
    await end();
    throw new KernelError('DEPENDENCY_UNAVAILABLE', 'LISTEN connection could not be opened', {
      cause,
    });
  }
  listening = true;
  sessions.add(listener);
  return listener;
}
