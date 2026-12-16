import type { PrefixedId } from '../ids.js';
import { zId } from '../validation/index.js';

/**
 * Source ingestion identifiers (S00 §8.1; S04 design §3): sources, snapshots, clauses and coverage
 * ledger entries. Brands come from the IF-03 `PrefixedId` helper; boundaries validate with `zId`.
 */
export type SrcId = PrefixedId<'src'>;
export type SnpId = PrefixedId<'snp'>;
export type ClsId = PrefixedId<'cls'>;
export type ClrId = PrefixedId<'clr'>;

export const zSrcId = zId('src');
export const zSnpId = zId('snp');
export const zClsId = zId('cls');
export const zClrId = zId('clr');
