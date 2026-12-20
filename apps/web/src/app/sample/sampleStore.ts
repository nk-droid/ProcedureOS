import type { SamplePersonaKey } from '@procedureos/contracts';

/*
 * Sample-workspace mode (judge path A2): which workspace the UI talks to and which persona acts in
 * it. The two request headers equal `SAMPLE_WORKSPACE_HEADER` and `SAMPLE_PERSONA_HEADER` in the
 * contracts (equality tested); they are kept local so the bundle does not pull in Zod. The server
 * alone decides what the headers mean; this store only chooses what to send.
 */
export const WORKSPACE_HEADER = 'x-pos-workspace';
export const PERSONA_HEADER = 'x-pos-persona';

/** The persona a judge starts as: the first of the seeded personas. */
export const DEFAULT_PERSONA: SamplePersonaKey = 'requester-author';

/** Commands that act on the live tenant's pointer, so they never carry the sample headers. */
const LIVE_ONLY_OPERATIONS: ReadonlySet<string> = new Set([
  'loadSampleWorkspace',
  'resetSampleWorkspace',
]);

const STORAGE_KEY = 'procedureos.sample';
const PERSONA_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;

export type SampleState = {
  readonly mode: 'live' | 'sample';
  readonly persona: SamplePersonaKey;
  /** The sample workspace disappeared under the person; set when the UI fell back to live. */
  readonly gone: boolean;
  /** A load was accepted; the UI enters the sample as soon as the server says it is ready. */
  readonly entering: boolean;
  /** Counts the sample workspaces this session replaced; a new one shares nothing cached. */
  readonly renewals: number;
};

export type SampleStore = {
  getState: () => SampleState;
  subscribe: (listener: () => void) => () => void;
  /** Switch to the sample workspace, keeping the chosen persona unless one is given. */
  enter: (persona?: SamplePersonaKey) => void;
  /** A reset put a fresh sample workspace in place of the one on screen: stay in it, as before. */
  renew: () => void;
  /** A load is under way: enter the sample once it is ready. */
  expect: () => void;
  /** Stop waiting for a load. */
  cancelExpect: () => void;
  /** Back to the live workspace. */
  leave: () => void;
  /** The server no longer has the sample workspace: back to live, and say so once. */
  drop: () => void;
  setPersona: (persona: SamplePersonaKey) => void;
  /** Headers for one operation; empty in live mode. */
  headers: (operation: string) => Record<string, string>;
};

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    // Access can throw when storage is blocked (privacy mode, sandboxed frame).
    return null;
  }
}

function restore(storage: StorageLike | null): SampleState {
  const initial: SampleState = {
    mode: 'live',
    persona: DEFAULT_PERSONA,
    gone: false,
    entering: false,
    renewals: 0,
  };
  try {
    const raw = storage?.getItem(STORAGE_KEY);
    if (raw === null || raw === undefined) return initial;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return initial;
    const { mode, persona } = parsed as Record<string, unknown>;
    return {
      mode: mode === 'sample' ? 'sample' : 'live',
      persona:
        typeof persona === 'string' && PERSONA_PATTERN.test(persona)
          ? (persona as SamplePersonaKey)
          : DEFAULT_PERSONA,
      gone: false,
      entering: false,
      renewals: 0,
    };
  } catch {
    return initial;
  }
}

/** `storage: null` keeps the choice in memory only (tests, blocked storage). */
export function createSampleStore(
  options: { readonly storage?: StorageLike | null } = {},
): SampleStore {
  const storage = options.storage === undefined ? defaultStorage() : options.storage;
  let state = restore(storage);
  const listeners = new Set<() => void>();

  const set = (next: SampleState): void => {
    if (
      next.mode === state.mode &&
      next.persona === state.persona &&
      next.gone === state.gone &&
      next.entering === state.entering &&
      next.renewals === state.renewals
    ) {
      return;
    }
    state = next;
    try {
      storage?.setItem(STORAGE_KEY, JSON.stringify({ mode: next.mode, persona: next.persona }));
    } catch {
      // Not persisted; the choice still holds for this session.
    }
    listeners.forEach((listener) => {
      listener();
    });
  };

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    enter: (persona) => {
      set({
        ...state,
        mode: 'sample',
        persona: persona ?? state.persona,
        gone: false,
        entering: false,
      });
    },
    renew: () => {
      set({
        ...state,
        mode: 'sample',
        gone: false,
        entering: false,
        renewals: state.renewals + 1,
      });
    },
    expect: () => {
      set({ ...state, entering: true });
    },
    cancelExpect: () => {
      set({ ...state, entering: false });
    },
    leave: () => {
      set({ ...state, mode: 'live', gone: false });
    },
    drop: () => {
      set({ ...state, mode: 'live', gone: true });
    },
    setPersona: (persona) => {
      set({ ...state, persona });
    },
    headers(operation) {
      if (state.mode !== 'sample' || LIVE_ONLY_OPERATIONS.has(operation)) return {};
      return { [WORKSPACE_HEADER]: 'sample', [PERSONA_HEADER]: state.persona };
    },
  };
}
