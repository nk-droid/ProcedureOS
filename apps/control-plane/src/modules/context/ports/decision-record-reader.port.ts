import type {
  CheckpointKind,
  CssId,
  DataOrigin,
  ExplanationChain,
  Instant,
  PrefixedId,
  ResourceRef,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';

/**
 * Ports S10 implements for S05 (P-05-08, S05-D10): S05 defines them so that it reads decision
 * records without importing S10 (no cycle). Fakes stand in until IF-29 lands.
 */

export type DecisionId = PrefixedId<'dec'>;
export type RunId = PrefixedId<'run'>;

/** One obligation ← rule ← fact paths chain of a decision. */
export type DecisionChainView = {
  readonly obligation: ExplanationChain['obligation'];
  readonly rule: ExplanationChain['rule'];
  /** `<fact>.<field>` paths the rule read, e.g. `qualityContext.applicableUnresolvedFinding`. */
  readonly factPaths: readonly string[];
};

/** A decision as S10 recorded it; S10 has already applied run visibility. */
export type DecisionTraceView = {
  readonly decisionId: DecisionId;
  readonly runId?: RunId;
  /** What the viewer must be allowed to read: the run, or the qualification scope. */
  readonly subject: ResourceRef & { readonly kind: 'EXECUTION' | 'QUALIFICATION_SCOPE' };
  /** The snapshot the decision was evaluated over. */
  readonly snapshotId: CssId;
  readonly chains: readonly DecisionChainView[];
};

export type RunContextStatus = {
  readonly runId: RunId;
  readonly terminal: boolean;
  readonly currentSnapshotIds: readonly CssId[];
  readonly lastCheckpointAt?: Instant;
  readonly lastExternalEffectAt?: Instant;
  readonly dataOrigin: DataOrigin;
};

export type DecisionRecordReader = {
  /** `null` when the decision does not exist or its run is not visible to the caller. */
  getDecision(
    ctx: TrustedContext,
    decisionId: DecisionId,
    /** The caller's open transaction; without one the reader opens its own. */
    tx?: Tx,
  ): Promise<DecisionTraceView | null>;
  getRunContextStatus(
    ctx: TrustedContext,
    runIds: readonly RunId[],
  ): Promise<readonly RunContextStatus[]>;
  listRunDecisions(
    ctx: TrustedContext,
    runId: RunId,
  ): Promise<
    readonly {
      readonly decisionId: DecisionId;
      readonly checkpoint: CheckpointKind;
      readonly snapshotId: CssId;
    }[]
  >;
};
