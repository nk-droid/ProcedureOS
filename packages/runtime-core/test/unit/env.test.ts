import { readFileSync } from 'node:fs';
import { ID_REGEX } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import {
  RUNTIME_CORE_VERSION,
  createRuntimeEnv,
  listIdSource,
  sequentialIdSource,
} from '../../src/index.js';
import type { RuntimeEvaluator, RuntimeEventDraft } from '../../src/index.js';

const evaluator: RuntimeEvaluator = {
  evaluate: () => ({ ok: true, value: { t: 'null' }, tri: null, steps: 0, errors: [] }),
};

describe('runtime environment (T10-004)', () => {
  it('draws valid, strictly increasing IDs that depend only on seed and call order', () => {
    const draw = () => {
      const ids = sequentialIdSource({ epochMs: Date.UTC(2026, 11, 16), seed: 7 });
      return [ids.next('run'), ids.next('stp'), ids.next('stp'), ids.next('dec')];
    };
    const first = draw();
    expect(draw()).toEqual(first);
    for (const id of first) expect(id).toMatch(ID_REGEX);
    const ulids = first.map((id) => id.slice(id.indexOf('_') + 1));
    expect([...ulids].sort()).toEqual(ulids);
    expect(new Set(ulids).size).toBe(ulids.length);
    const other = sequentialIdSource({ epochMs: Date.UTC(2026, 11, 16), seed: 8 }).next('run');
    expect(other).not.toBe(first[0]);
  });

  it('rejects a time that does not fit a ULID', () => {
    expect(() => sequentialIdSource({ epochMs: 2 ** 48 })).toThrow(RangeError);
    expect(() => sequentialIdSource({ epochMs: -1 })).toThrow(RangeError);
  });

  it('replays shell-supplied IDs in order and checks their prefix', () => {
    const ids = listIdSource(['stp_01JF0000000000000000000001', 'dec_01JF0000000000000000000002']);
    expect(ids.next('stp')).toBe('stp_01JF0000000000000000000001');
    expect(() => ids.next('stp')).toThrow(RangeError);
  });

  it('validates the environment and caps auto-transitions at 200 (S10-DR-082)', () => {
    const ids = sequentialIdSource({ epochMs: 0 });
    const env = createRuntimeEnv({ now: '2026-12-16T09:00:00.000Z', ids, evaluator });
    expect(env.maxAutoTransitions).toBe(200);
    expect(() => createRuntimeEnv({ now: '2026-12-16', ids, evaluator })).toThrow(RangeError);
    for (const max of [0, 201, 1.5]) {
      expect(() =>
        createRuntimeEnv({
          now: '2026-12-16T09:00:00.000Z',
          ids,
          evaluator,
          maxAutoTransitions: max,
        }),
      ).toThrow(RangeError);
    }
  });

  it('records the package version on decisions', () => {
    const pkg = JSON.parse(
      readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
    ) as { version: string };
    expect(RUNTIME_CORE_VERSION).toBe(pkg.version);
  });
});

describe('event drafts', () => {
  it('type their data from the contract event schemas', () => {
    const draft: RuntimeEventDraft = {
      type: 'ExecutionStateChanged',
      data: {
        runId: 'run_01JF0000000000000000000000',
        from: 'READY',
        to: 'RUNNING',
        blockReasonCodes: [],
      },
    };
    expect(draft.data).toHaveProperty('to', 'RUNNING');
  });
});
