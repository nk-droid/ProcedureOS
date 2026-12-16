import type { Instant, Tx } from '@procedureos/contracts';

/** S14 operational holds (IF-30), queried live at selection time. */
export type OperationalHoldView = { readonly holdId: string; readonly reasonKey: string };

export type HoldQuery = {
  activeHolds(
    tx: Tx,
    target: { readonly kind: string; readonly id: string },
    action: string,
    at: Instant,
  ): Promise<readonly OperationalHoldView[]>;
};
