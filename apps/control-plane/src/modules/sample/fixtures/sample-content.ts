/** The sample workspace's bundled content; see `scripts/sample-content.ts`. */
export type SampleSeedStep = {
  readonly id: string;
  readonly command: string;
  readonly payload: Record<string, unknown>;
  /** A sample account ID (`sample:…`). */
  readonly actor: string;
  readonly idempotencyKey: string;
};

export type SampleContent = {
  /** SOP-SQ-001 storage bodies: page version 1 is v1.0, page version 2 is v1.1. */
  readonly sopStorage: { readonly v1: string; readonly v2: string };
  /** The reference procedure 1.0.0, PDL YAML. */
  readonly procedurePdl: string;
  /** 1.0.0 with the CF-UNAUTHORIZED-SUCCESS-PATH edit: fails with OBLIGATION_UNSATISFIABLE. */
  readonly brokenDraftPdl: string;
  /** The COMPACT_3 seed plan, bound to the sample personas. */
  readonly seedSteps: readonly SampleSeedStep[];
};
