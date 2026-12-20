import type { SourceDiff, SourceView } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { basisOf, changesFor } from '../sopChange.js';

const snapshot = (snapshotId: string, sourceVersion: number, retrievedAt: string) =>
  ({ snapshotId, sourceVersion, retrievedAt }) as unknown as SourceView['snapshots'][number];
const FIRST = snapshot('snp_1', 1, '2026-12-01T10:00:00.000Z');
const SECOND = snapshot('snp_2', 2, '2026-12-10T10:00:00.000Z');
const THIRD = snapshot('snp_3', 3, '2026-12-15T10:00:00.000Z');
const ALL = [THIRD, FIRST, SECOND];
const writtenAt = (createdAt: string) => ({ createdAt });
const none = new Set<string>();

const diff = (...entries: [string, string | undefined, string | undefined][]) =>
  ({
    entries: entries.map(([kind, fromAnchor, toAnchor]) => ({ kind, fromAnchor, toAnchor })),
  }) as unknown as SourceDiff;

describe('which page version a procedure was written from', () => {
  it('is the newest one imported before the version was written', () => {
    expect(basisOf(writtenAt('2026-12-05T00:00:00.000Z'), none, ALL)).toBe(FIRST);
    expect(basisOf(writtenAt('2026-12-12T00:00:00.000Z'), none, ALL)).toBe(SECOND);
    expect(basisOf(writtenAt('2026-12-16T00:00:00.000Z'), none, ALL)).toBe(THIRD);
  });

  it('is the one its citations name, whenever it was written', () => {
    const named = new Set(['snp_2']);
    expect(basisOf(writtenAt('2026-12-16T00:00:00.000Z'), named, ALL)).toBe(SECOND);
  });

  it('falls back to the oldest when the version predates every import', () => {
    expect(basisOf(writtenAt('2026-11-01T00:00:00.000Z'), none, ALL)).toBe(FIRST);
  });
});

describe('what a new SOP means for a version', () => {
  const cited = new Set(['id:SQ-1.1', 'id:SQ-4.5']);

  it('counts every added clause, and the changed and removed clauses it cites', () => {
    expect(
      changesFor(
        cited,
        diff(
          ['ADDED', undefined, 'id:SQ-3.3'],
          ['MODIFIED', 'id:SQ-4.5', 'id:SQ-4.5'],
          ['MODIFIED', 'id:SQ-9.9', 'id:SQ-9.9'],
          ['REMOVED', 'id:SQ-1.1', undefined],
        ),
      ),
    ).toEqual({ added: ['id:SQ-3.3'], changed: ['id:SQ-4.5'], removed: ['id:SQ-1.1'] });
  });

  it('is not outdated by formatting, moves or clauses it does not cite', () => {
    expect(
      changesFor(
        cited,
        diff(
          ['EDITORIAL', 'id:SQ-1.1', 'id:SQ-1.1'],
          ['MOVED', 'id:SQ-4.5', 'id:SQ-4.5'],
          ['REMOVED', 'id:SQ-9.9', undefined],
        ),
      ),
    ).toBeUndefined();
  });
});
