/**
 * The slice of the pinned IR that S11 reads. Structural on purpose: the control plane does not
 * depend on the compiler package, and the adapter fails closed on any shape outside these types
 * (T11-003). `HumanIrContext` is what an `IrContextSource` loads for a step's procedure version.
 */

export type IrAssignment = {
  readonly role: string;
  readonly strategy?: string | null;
  /** The type-checked expression of strategy `FROM_INPUT`. */
  readonly fromInput?: { readonly refs: readonly string[] } | null;
};

export type IrHumanNode = {
  readonly id: string;
  readonly type: string;
  readonly assignment?: IrAssignment | null;
  /** Type-specific configuration (`approverRole`, `mode`, `sod`, `form`, ...). */
  readonly config?: Readonly<Record<string, unknown>> | null;
  readonly due?: string | null;
  /** The node's revalidation checkpoint, e.g. `CONTROLLED_APPROVAL`. */
  readonly checkpoint?: string | null;
};

export type IrRole = { readonly key: string; readonly mappingKey: string };

export type IrForm = {
  readonly ref: string;
  readonly contentHash: string;
  /** A PDL form definition, as the compiler normalized it. */
  readonly normalized: unknown;
};

export type HumanIrContext = {
  readonly roles: readonly IrRole[];
  readonly forms: readonly IrForm[];
  readonly policies: {
    readonly requesterSelfApproval: 'FORBIDDEN' | 'ALLOWED';
    readonly evidencePerformerSoleApproval: 'FORBIDDEN' | 'ALLOWED';
  };
  readonly obligations: readonly {
    readonly id: string;
    readonly satisfiedBy: { readonly node: string };
  }[];
  /** The IR's default-locale label texts by key (step titles, instructions). */
  readonly labels?: Readonly<Record<string, string>>;
  /** The node as the pinned IR has it; used when the step view does not carry the policy. */
  readonly node?: IrHumanNode;
  /** IR `checkpoints`: revalidation kinds and the nodes they cover (none listed: every node). */
  readonly checkpoints?: readonly { readonly kind: string; readonly nodes: readonly string[] }[];
};
