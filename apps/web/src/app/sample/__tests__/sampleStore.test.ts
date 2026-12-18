import { describe, expect, it } from 'vitest';
import { SAMPLE_PERSONA_HEADER, SAMPLE_WORKSPACE_HEADER } from '@procedureos/contracts';
import {
  DEFAULT_PERSONA,
  PERSONA_HEADER,
  WORKSPACE_HEADER,
  createSampleStore,
} from '../sampleStore.js';

function memoryStorage(initial?: string) {
  const data = new Map<string, string>();
  if (initial !== undefined) data.set('procedureos.sample', initial);
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
  };
}

describe('sample store', () => {
  it('uses the header names of the contracts', () => {
    expect(WORKSPACE_HEADER).toBe(SAMPLE_WORKSPACE_HEADER);
    expect(PERSONA_HEADER).toBe(SAMPLE_PERSONA_HEADER);
  });

  it('sends no headers in live mode', () => {
    const store = createSampleStore({ storage: null });
    expect(store.getState().mode).toBe('live');
    expect(store.headers('listProcedures')).toEqual({});
  });

  it('sends both headers in sample mode, with the chosen persona', () => {
    const store = createSampleStore({ storage: null });
    store.enter();
    expect(store.headers('listProcedures')).toEqual({
      'x-pos-workspace': 'sample',
      'x-pos-persona': DEFAULT_PERSONA,
    });
    store.setPersona('quality-reviewer');
    expect(store.headers('submitEvidence')['x-pos-persona']).toBe('quality-reviewer');
  });

  it('keeps load and reset on the live tenant even in sample mode', () => {
    const store = createSampleStore({ storage: null });
    store.enter();
    expect(store.headers('loadSampleWorkspace')).toEqual({});
    expect(store.headers('resetSampleWorkspace')).toEqual({});
    expect(store.headers('publishSampleSopRevision')).not.toEqual({});
  });

  it('notifies only when something changed', () => {
    const store = createSampleStore({ storage: null });
    let calls = 0;
    store.subscribe(() => {
      calls += 1;
    });
    store.leave();
    store.enter();
    store.enter();
    store.setPersona('control-owner');
    store.setPersona('control-owner');
    expect(calls).toBe(2);
  });

  it('persists the mode and persona, and restores them', () => {
    const storage = memoryStorage();
    const first = createSampleStore({ storage });
    first.enter('control-owner');
    const second = createSampleStore({ storage });
    expect(second.getState()).toMatchObject({ mode: 'sample', persona: 'control-owner' });
    second.leave();
    expect(createSampleStore({ storage }).getState().mode).toBe('live');
  });

  it('ignores a stored value it cannot read', () => {
    for (const raw of ['not json', '"x"', '{"mode":"sample","persona":"Bad Key!"}']) {
      const state = createSampleStore({ storage: memoryStorage(raw) }).getState();
      expect(state.persona).toBe(DEFAULT_PERSONA);
    }
    expect(createSampleStore({ storage: memoryStorage('not json') }).getState().mode).toBe('live');
  });

  it('works when storage throws', () => {
    const blocked = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    const store = createSampleStore({ storage: blocked });
    store.enter();
    expect(store.getState().mode).toBe('sample');
  });

  it('drops back to live and remembers that the sample is gone', () => {
    const store = createSampleStore({ storage: null });
    store.enter();
    store.drop();
    expect(store.getState()).toMatchObject({ mode: 'live', gone: true });
    store.enter();
    expect(store.getState().gone).toBe(false);
  });
});
