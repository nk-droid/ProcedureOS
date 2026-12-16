import type { ClauseMapping, TrustedContext, Tx } from '@procedureos/contracts';

/** S04 coverage ledger (IF-13): what blocks publication and what the version records. */
export type CoverageLedgerQuery = {
  publicationBlockers(
    tx: Tx,
    ctx: TrustedContext,
    q: { draftId: string; snapshotIds: readonly string[] },
  ): Promise<{
    readonly unresolvedMaterial: readonly { clauseId: string; anchor: string }[];
    readonly digest: string;
    readonly counts: Readonly<Record<string, number>>;
    readonly mappings: readonly ClauseMapping[];
  }>;
};
