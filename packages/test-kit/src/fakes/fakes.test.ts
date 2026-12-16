import type { TrustedContext, Tx } from '@procedureos/contracts';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  FakeInProductionError,
  FakeProcedureDraftService,
  FakeProcedureVersionSelector,
  FakeStaleRevisionError,
  assertNoFakesInProduction,
  resetLoadedFakes,
} from './index.js';

const tx = {} as Tx;
const ctx = (environment: TrustedContext['environment'] = 'development') =>
  ({ environment }) as TrustedContext;
const PRC = 'prc_01JF0000000000000000000009' as const;
const at = (iso: string) => iso as never;

beforeEach(() => {
  resetLoadedFakes();
});

describe('FakeProcedureDraftService', () => {
  it('keeps unknown fields, counts revisions and patches by JSON pointer', async () => {
    const drafts = new FakeProcedureDraftService();
    const { draftId } = await drafts.createDraft(tx, ctx(), {
      procedureId: PRC,
      origin: 'MANUAL',
      document: { pdlVersion: '1.0', future: { keep: true }, nodes: [{ id: 'a' }] },
    });
    const saved = await drafts.applyDraftPatch(tx, ctx(), {
      draftId,
      expectedRevision: 1,
      ops: [
        { op: 'add', path: '/nodes/-', value: { id: 'b' } },
        { op: 'replace', path: '/future/keep', value: false },
        { op: 'remove', path: '/pdlVersion' },
      ],
      saveKind: 'SYSTEM',
      reason: 'test',
    });
    expect(saved.revision).toBe(2);
    const view = await drafts.getDraft(tx, ctx(), draftId);
    expect(view.document).toEqual({ future: { keep: false }, nodes: [{ id: 'a' }, { id: 'b' }] });
    expect(drafts.history(draftId)).toHaveLength(2);
  });

  it('refuses a stale expected revision', async () => {
    const drafts = new FakeProcedureDraftService();
    const { draftId } = await drafts.createDraft(tx, ctx(), { procedureId: PRC, origin: 'MANUAL' });
    await expect(
      drafts.applyDraftPatch(tx, ctx(), {
        draftId,
        expectedRevision: 7,
        ops: [],
        saveKind: 'SYSTEM',
        reason: 'x',
      }),
    ).rejects.toBeInstanceOf(FakeStaleRevisionError);
  });
});

describe('FakeProcedureVersionSelector', () => {
  const published = (n: number, from: string, extra: object = {}) => ({
    versionId: `pv_0000000000000000000000000${String(n)}` as const,
    procedureKey: 'supplier.qualification',
    semver: `1.${String(n)}.0`,
    artifactHash: `sha256:a${String(n)}`,
    irHash: `sha256:b${String(n)}`,
    effectiveFrom: at(from),
    ...extra,
  });
  const req = (when: string, dimensions: Record<string, string> = {}) => ({
    procedureKey: 'supplier.qualification',
    scope: { dimensions },
    at: at(when),
    purpose: 'NEW_EXECUTION' as const,
  });

  it('selects the newest effective version and explains the rest', async () => {
    const selector = new FakeProcedureVersionSelector()
      .publish(published(1, '2026-01-01T00:00:00.000Z'))
      .publish(published(2, '2026-06-01T00:00:00.000Z'));
    const early = await selector.selectEligibleVersion(tx, ctx(), req('2026-03-01T00:00:00.000Z'));
    expect(early).toMatchObject({ outcome: 'SELECTED', semver: '1.1.0' });
    const late = await selector.selectEligibleVersion(tx, ctx(), req('2026-07-01T00:00:00.000Z'));
    expect(late).toMatchObject({ outcome: 'SELECTED', semver: '1.2.0' });
    const before = await selector.selectEligibleVersion(tx, ctx(), req('2025-01-01T00:00:00.000Z'));
    expect(before).toMatchObject({ outcome: 'NO_ELIGIBLE_VERSION' });
  });

  it('applies applicability and blocks on a suspended governing version', async () => {
    const selector = new FakeProcedureVersionSelector()
      .publish(
        published(1, '2026-01-01T00:00:00.000Z', {
          applicability: {
            kind: 'DIMENSIONS',
            constraints: [{ dimension: 'site', anyOf: ['plant-a'] }],
          },
        }),
      )
      .publish(published(2, '2026-02-01T00:00:00.000Z', { state: 'SUSPENDED' }));
    expect(
      await selector.selectEligibleVersion(tx, ctx(), req('2026-03-01T00:00:00.000Z')),
    ).toMatchObject({
      outcome: 'NO_ELIGIBLE_VERSION',
      reasons: [{ code: 'GOVERNING_VERSION_SUSPENDED' }],
    });
    const none = await new FakeProcedureVersionSelector()
      .publish(
        published(1, '2026-01-01T00:00:00.000Z', {
          applicability: {
            kind: 'DIMENSIONS',
            constraints: [{ dimension: 'site', anyOf: ['plant-a'] }],
          },
        }),
      )
      .selectEligibleVersion(tx, ctx(), req('2026-03-01T00:00:00.000Z', { site: 'plant-b' }));
    expect(none).toMatchObject({
      reasons: [{ code: 'APPLICABILITY_NOT_MATCHED' }],
    });
  });
});

describe('assertNoFakesInProduction', () => {
  it('passes in development and for no fakes, and fails for a loaded fake elsewhere', () => {
    assertNoFakesInProduction('production');
    const drafts = new FakeProcedureDraftService();
    assertNoFakesInProduction('development');
    expect(() => {
      assertNoFakesInProduction('production');
    }).toThrow(FakeInProductionError);
    expect(() => {
      assertNoFakesInProduction('staging');
    }).toThrow(/FakeProcedureDraftService/);
    expect(() =>
      drafts.createDraft(tx, ctx('production'), { procedureId: PRC, origin: 'MANUAL' }),
    ).toThrow(FakeInProductionError);
  });
});
