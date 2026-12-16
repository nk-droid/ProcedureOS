import { ContextSnapshot } from '@procedureos/contracts';
import type { CctId, CssId, Instant } from '@procedureos/contracts';
import { UlidGenerator } from '@procedureos/kernel';
import { describe, expect, it } from 'vitest';
import { FRESH_UNTIL, NOW } from '../__tests__/fixtures/derivation.js';
import { snapshotInput } from '../__tests__/fixtures/snapshots.js';
import { freshnessEligibility, isReusable, snapshotFreshUntil } from './freshness.js';
import { buildSnapshot } from './snapshot-builder.js';
import { changedFieldPaths } from './snapshot-hash.js';

/** T05-013: the DR-131 hash, the change list, freshness and eligibility (pure parts). */

const ids = new UlidGenerator();
const CONTRACT: CctId = ids.next('cct');
const ID: CssId = ids.next('css');

describe('buildSnapshot and the DR-131 hash', () => {
  it('builds a snapshot the contract accepts', () => {
    const built = buildSnapshot(snapshotInput({ id: ID, contractId: CONTRACT }));
    expect(ContextSnapshot.safeParse(built.snapshot).success).toBe(true);
    expect(built.snapshot).toMatchObject({
      state: 'known',
      evaluation: { checkedAt: NOW, freshUntil: FRESH_UNTIL },
      consistency: { model: 'READ_AT_CHECKPOINT', atomicExternalLock: false, maxAgeSeconds: 120 },
      changedFields: [],
    });
  });

  it('gives identical inputs identical hashes, whatever order the sources answered in', () => {
    const input = snapshotInput({ id: ID, contractId: CONTRACT });
    const a = buildSnapshot(input).snapshot.hash;
    expect(buildSnapshot(input).snapshot.hash).toBe(a);
    expect(buildSnapshot({ ...input, sources: [...input.sources].reverse() }).snapshot.hash).toBe(
      a,
    );
  });

  it('changes the hash with the checkpoint, the evaluation time or an observed version', () => {
    const input = snapshotInput({ id: ID, contractId: CONTRACT });
    const base = buildSnapshot(input).snapshot.hash;
    const other = buildSnapshot(
      snapshotInput({ id: ID, contractId: CONTRACT, checkpoint: 'CONTROLLED_APPROVAL' }),
    ).snapshot.hash;
    const later = buildSnapshot(
      snapshotInput({ id: ID, contractId: CONTRACT, evaluationTime: FRESH_UNTIL }),
    ).snapshot.hash;
    const [first, ...rest] = input.sources;
    if (first === undefined) throw new Error('no source');
    const bumped = buildSnapshot({
      ...input,
      sources: [
        { ...first, observed: first.observed.map((o) => ({ ...o, version: '4' })) },
        ...rest,
      ],
    }).snapshot.hash;
    expect(new Set([base, other, later, bumped]).size).toBe(4);
  });

  it('lists the fact paths whose value or state changed (S05-DR-132)', () => {
    const before = buildSnapshot(snapshotInput({ id: ID, contractId: CONTRACT })).snapshot;
    const after = buildSnapshot(
      snapshotInput({
        id: ids.next('css'),
        contractId: CONTRACT,
        adverse: true,
        previous: { id: before.id, facts: before.facts },
      }),
    ).snapshot;
    expect(after.previousSnapshotId).toBe(before.id);
    expect(after.changedFields).toEqual([
      'qualityContext.applicableUnresolvedFinding',
      'qualityContext.nonWaivableBlocker',
      'qualityContext.sourceFindingIds',
    ]);
    expect(changedFieldPaths(before, before)).toEqual([]);
  });
});

describe('freshness (S05-DR-110 – -112, -122)', () => {
  const at = (iso: string) => iso as Instant;

  it('takes the earliest freshUntil of the required sources', () => {
    expect(
      snapshotFreshUntil([
        { role: 'REQUIRED', freshUntil: at('2026-12-16T10:02:00.000Z') },
        { role: 'REQUIRED', freshUntil: at('2026-12-16T10:01:00.000Z') },
        { role: 'OPTIONAL', freshUntil: at('2026-12-16T10:00:30.000Z') },
      ]),
    ).toBe('2026-12-16T10:01:00.000Z');
    expect(snapshotFreshUntil([{ role: 'REQUIRED' }])).toBeNull();
  });

  const checkpoint = {
    purpose: 'CHECKPOINT' as const,
    accessContext: 'INVOKING_USER' as const,
    sandbox: false,
    freshUntil: FRESH_UNTIL,
  };

  it.each([
    ['CHECKPOINT', checkpoint, {}, { ok: true }],
    ['ON_DEMAND', { ...checkpoint, purpose: 'ON_DEMAND' as const }, {}, { ok: true }],
    [
      'BACKGROUND_REFRESH',
      {
        ...checkpoint,
        purpose: 'BACKGROUND_REFRESH' as const,
        accessContext: 'APP_SERVICE_PRINCIPAL' as const,
      },
      {},
      { ok: false, detail: 'SNAPSHOT_NOT_ELIGIBLE' },
    ],
    [
      'PREVIEW',
      { ...checkpoint, purpose: 'PREVIEW' as const },
      {},
      { ok: false, detail: 'SNAPSHOT_NOT_ELIGIBLE' },
    ],
    [
      'SANDBOX outside the sandbox runtime',
      {
        ...checkpoint,
        purpose: 'SANDBOX' as const,
        accessContext: 'SANDBOX_USER' as const,
        sandbox: true,
      },
      {},
      { ok: false, detail: 'SNAPSHOT_NOT_ELIGIBLE' },
    ],
    [
      'SANDBOX in the sandbox runtime',
      {
        ...checkpoint,
        purpose: 'SANDBOX' as const,
        accessContext: 'SANDBOX_USER' as const,
        sandbox: true,
      },
      { sandboxRuntime: true },
      { ok: true },
    ],
  ])('assertFresh eligibility: %s', (_name, snapshot, options, expected) => {
    expect(freshnessEligibility(snapshot, NOW, options)).toMatchObject(expected);
  });

  it('is stale at freshUntil (half-open)', () => {
    expect(freshnessEligibility(checkpoint, FRESH_UNTIL)).toEqual({
      ok: false,
      code: 'CONTEXT_STALE',
      remediation: 'REFRESH',
    });
  });

  it('reuses only a fresh CHECKPOINT of the same key, never on forceRefresh (S05-DR-111)', () => {
    const key = {
      contractId: 'cct_1',
      contractHash: 'h',
      scopeHash: 's',
      checkpoint: 'RUN_START',
      principalRef: EVALUATOR_REF,
      accessContext: 'INVOKING_USER' as const,
    };
    const candidate = {
      ...key,
      purpose: 'CHECKPOINT' as const,
      sandbox: false,
      freshUntil: FRESH_UNTIL,
    };
    expect(isReusable(candidate, key, NOW)).toBe(true);
    expect(isReusable(candidate, key, FRESH_UNTIL)).toBe(false);
    expect(isReusable(candidate, { ...key, forceRefresh: true }, NOW)).toBe(false);
    expect(isReusable(candidate, { ...key, principalRef: 'other' }, NOW)).toBe(false);
    expect(isReusable({ ...candidate, purpose: 'BACKGROUND_REFRESH' }, key, NOW)).toBe(false);
  });
});

const EVALUATOR_REF = '557058:evaluator';
