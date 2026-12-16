import { CANONICAL_ENUMS } from '@procedureos/contracts';
import { z } from '../zod.js';

/**
 * Canonical IR v1.0.0 (IF-21, design §4.7, S06-DR-054): the runtime's input. Sections are
 * strict; normalized blobs (node config, inline contracts, policies owned by other services) are
 * open records. The IR holds no timestamps, tenant or principal data.
 */

export const Sha256Schema = z.string().regex(/^sha256:[0-9a-f]{64}$/);
const Id = z.string().min(1);
const Ids = z.array(Id);
const LabelRefSchema = z.strictObject({ key: z.string().min(1) });
const Token = z.string().regex(/^[A-Z][A-Z0-9_]*$/);
const Open = z.record(z.string(), z.unknown());

export type IRType = {
  kind:
    | 'string'
    | 'boolean'
    | 'tribool'
    | 'integer'
    | 'decimal'
    | 'datetime'
    | 'duration'
    | 'enum'
    | 'array'
    | 'object';
  nullable: boolean;
  values?: string[] | undefined;
  of?: IRType | undefined;
  fields?: Record<string, IRType> | undefined;
  schemaRef?: string | undefined;
};

export const IRTypeSchema: z.ZodType<IRType> = z.lazy(() =>
  z.strictObject({
    kind: z.enum([
      'string',
      'boolean',
      'tribool',
      'integer',
      'decimal',
      'datetime',
      'duration',
      'enum',
      'array',
      'object',
    ]),
    nullable: z.boolean(),
    values: z.array(z.string()).optional(),
    of: IRTypeSchema.optional(),
    fields: z.record(z.string(), IRTypeSchema).optional(),
    schemaRef: z.string().optional(),
  }),
);

/** A type-checked expression: canonical print, AST (pdl `ExprNode`), type and references. */
export const IRExprSchema = z.strictObject({
  src: z.string().min(1),
  ast: z.looseObject({ k: z.string() }),
  type: IRTypeSchema,
  refs: z.array(z.string()),
  contextRefs: z.array(z.string()),
});
export type IRExprOut = z.infer<typeof IRExprSchema>;

const DataDecl = {
  name: Id,
  type: IRTypeSchema,
  required: z.boolean(),
  default: z.unknown(),
  sensitivity: z.enum(['PUBLIC', 'INTERNAL', 'CONFIDENTIAL', 'RESTRICTED']),
  label: LabelRefSchema,
};

const RouteClassSchema = z.enum(['PROCEED', 'REVIEW', 'HOLD']);
export const IROutcomeSchema = z.strictObject({
  route: z.string().min(1),
  routeClass: RouteClassSchema,
  permittedDispositions: z.array(z.string()),
  activate: Ids,
});

const RuleSchema = z.strictObject({
  id: Id,
  order: z.int().min(0),
  when: IRExprSchema,
  inputs: z.array(
    z.strictObject({
      path: z.string(),
      type: IRTypeSchema,
      required: z.boolean(),
      factRoot: z.string().nullable(),
    }),
  ),
  outcomes: z.strictObject({
    TRUE: IROutcomeSchema,
    FALSE: z.literal('NEXT'),
    UNKNOWN: z.union([z.literal('NEXT'), IROutcomeSchema]),
  }),
  appliesTo: z
    .strictObject({ scopeKinds: z.array(z.string()), when: IRExprSchema.nullable() })
    .nullable(),
  provenance: z.array(z.string()),
  rationale: z.strictObject({ reference: z.string(), text: z.string() }).nullable(),
});

export const IRRuleSetSchema = z.strictObject({
  evaluation: z.literal('FIRST_MATCH_IN_DECLARED_ORDER'),
  output: z.strictObject({
    name: Id,
    schemaRef: z.string(),
    schemaHash: Sha256Schema,
    fields: z.array(z.string()),
  }),
  routeClasses: z.record(z.string(), RouteClassSchema),
  evaluatedAt: Ids,
  otherwise: IROutcomeSchema,
  rules: z.array(RuleSchema),
});

export const IRObligationSchema = z.strictObject({
  id: Id,
  label: LabelRefSchema,
  applicability: z.strictObject({
    kind: z.enum(['ALWAYS', 'ALWAYS_BEFORE_QUALIFICATION', 'ACTIVATED_BY_RULE', 'CONDITIONAL']),
    when: IRExprSchema.nullable(),
    activatedBy: Ids,
  }),
  lifecycle: z.enum(['EXECUTION_GATE', 'QUALIFICATION_CONDITION']),
  satisfiedBy: z.strictObject({
    node: Id,
    evidenceContract: z.string().nullable(),
    approvalRole: z.string().nullable(),
    approvalOutcome: z.literal('APPROVE').nullable(),
  }),
  waivable: z.boolean(),
  owner: z.string().nullable(),
  dueWithin: z.string().nullable(),
  breachPolicy: Token.nullable(),
  retirement: z.literal('EXPLICIT_AUTHORIZED_DISPOSITION'),
  preserveOriginalDecision: z.literal(true),
  provenance: z.array(z.string()),
});

export const IREvidenceRequirementSchema = z.strictObject({
  id: z.string(),
  node: Id,
  contractRef: z.string(),
  contractHash: Sha256Schema,
  requiredWhen: z.union([
    z.strictObject({ kind: z.literal('ALWAYS') }),
    z.strictObject({ kind: z.literal('OBLIGATION_ACTIVE'), obligation: Id }),
  ]),
  minItems: z.int().min(1),
  acceptableMethods: z.array(z.enum(CANONICAL_ENUMS.EvidenceVerificationMethod)),
  reviewerRole: z.string().nullable(),
});

export const IRNodeSchema = z.strictObject({
  id: Id,
  type: z.enum(CANONICAL_ENUMS.NodeType),
  name: LabelRefSchema,
  controlled: z.boolean(),
  outcomes: z.array(z.string()),
  assignment: z
    .strictObject({
      role: Id,
      strategy: z.enum(['ROLE_QUEUE', 'REQUESTER', 'FROM_INPUT']),
      fromInput: IRExprSchema.nullable(),
    })
    .nullable(),
  config: Open,
  inputs: z.record(z.string(), IRExprSchema),
  set: z.record(z.string(), IRExprSchema),
  evidence: z.array(z.string()),
  satisfies: Ids,
  checkpoint: Token.nullable(),
  retry: Open.nullable(),
  timeout: z.strictObject({ after: z.string() }).nullable(),
  onFailure: z.strictObject({ raise: Id }).nullable(),
  due: z.string().nullable(),
  replaces: Ids,
  features: z.array(z.string()),
});

export const IREdgeSchema = z.strictObject({
  id: Id,
  from: Id,
  to: Id,
  on: z.string().min(1),
  guard: IRExprSchema.nullable(),
  priority: z.int().min(0),
  isDefault: z.boolean(),
  label: LabelRefSchema.nullable(),
  loop: z.null(),
});

const Normalized = z.strictObject({
  ref: z.string(),
  contentHash: Sha256Schema,
  normalized: z.unknown(),
});

export const IRProvenanceEntrySchema = z.strictObject({
  id: z.string(),
  target: z.strictObject({
    kind: z.enum([
      'procedure',
      'node',
      'edge',
      'rule',
      'obligation',
      'evidence',
      'role',
      'input',
      'policy',
      'field',
    ]),
    id: z.string(),
    pointer: z.string(),
  }),
  clauses: z.array(
    z.strictObject({
      anchor: z.string(),
      snapshotId: z.string().nullable(),
      span: z.strictObject({ start: z.int().min(0), end: z.int().min(0) }).nullable(),
    }),
  ),
  config: z.string().nullable(),
  grounding: z.string(),
  extractionItemId: z.string().nullable(),
});

export const DependencyLockfileSchema = z.strictObject({
  imports: z.array(
    z.strictObject({ package: z.string(), version: z.string(), integrity: z.string() }),
  ),
  refs: z.array(
    z.strictObject({
      ref: z.string(),
      kind: z.string(),
      contentHash: Sha256Schema,
      origin: z.string(),
    }),
  ),
  procedures: z.array(
    z.strictObject({ ref: z.string(), versionId: z.string(), artifactHash: Sha256Schema }),
  ),
});

export const IRHashesSchema = z.strictObject({
  sourceHash: Sha256Schema,
  semanticHash: Sha256Schema,
  lockfileHash: Sha256Schema,
  irHash: Sha256Schema,
});

export const ProcedureIRSchema = z.strictObject({
  irVersion: z.literal('1.0.0'),
  pdlSchemaVersion: z.literal('1.1'),
  compiler: z.strictObject({
    name: z.literal('@procedureos/compiler'),
    version: z.string(),
    optionsHash: Sha256Schema,
    features: z.array(z.string()),
    evaluatorProfile: z.strictObject({
      decimalPrecision: z.literal(34),
      rounding: z.literal('HALF_EVEN'),
      stepLimit: z.int(),
      collectionLimit: z.int(),
      stringLimit: z.int(),
    }),
  }),
  procedure: z.strictObject({
    key: z.string(),
    releaseVersion: z.string(),
    domain: z.string(),
    name: LabelRefSchema,
    description: LabelRefSchema,
  }),
  inputs: z.array(z.strictObject(DataDecl)),
  outputs: z.array(z.strictObject({ ...DataDecl, from: IRExprSchema })),
  variables: z.array(z.strictObject(DataDecl)),
  roles: z.array(
    z.strictObject({
      key: Id,
      mappingKey: z.string(),
      minMembers: z.int().min(1),
      allowGroups: z.boolean(),
      label: LabelRefSchema,
    }),
  ),
  policies: z.strictObject({
    requesterSelfApproval: z.enum(['FORBIDDEN', 'ALLOWED']),
    evidencePerformerSoleApproval: z.enum(['FORBIDDEN', 'ALLOWED']),
    authorPublisherSeparation: z.enum(['REQUIRED', 'TENANT_DEFAULT']),
    obligationRetirement: z.literal('EXPLICIT_AUTHORIZED_DISPOSITION'),
    preserveOriginalDecision: z.literal(true),
    defaultLifecycle: z.enum(['EXECUTION_GATE', 'QUALIFICATION_CONDITION']),
    waivers: z.strictObject({
      requireExpiry: z.literal(true),
      maxDuration: z.string(),
      approverRole: z.string().nullable(),
    }),
    separationOfDuties: z.array(
      z.strictObject({ id: Id, kind: z.literal('DISTINCT_PERFORMERS'), nodes: Ids }),
    ),
  }),
  evaluationContext: z
    .strictObject({
      evaluationTimeSource: z.literal('TRUSTED_RUNTIME_PER_EVALUATION'),
      retryAndReplay: z.literal('REUSE_RECORDED_EVALUATION_TIME'),
    })
    .nullable(),
  qualificationScope: z
    .strictObject({
      kind: z.string(),
      /** Resolved from the package defining the kind; null until scope kinds resolve (R1). */
      subjectKind: z.string().nullable(),
      bindings: z.record(z.string(), IRExprSchema),
      missingDimension: z.literal('REQUIRE_IDENTITY_REVIEW'),
      broadening: z.literal('EXPLICIT_REVIEWED_SCOPE_VERSION_ONLY'),
      membershipRef: z.string().nullable(),
    })
    .nullable(),
  contextContract: Normalized.nullable(),
  contextFacts: z.array(
    z.strictObject({
      root: Id,
      schemaRef: z.string(),
      schemaHash: Sha256Schema,
      fields: z.array(
        z.strictObject({
          name: Id,
          type: IRTypeSchema,
          required: z.boolean(),
          sources: z.array(z.string()),
          maxAgeSeconds: z.int().nullable(),
        }),
      ),
    }),
  ),
  decisionRules: IRRuleSetSchema.nullable(),
  obligations: z.array(IRObligationSchema),
  evidenceRequirements: z.array(IREvidenceRequirementSchema),
  evidenceContracts: z.array(Normalized),
  forms: z.array(Normalized),
  nodes: z.array(IRNodeSchema),
  edges: z.array(IREdgeSchema),
  graph: z.strictObject({
    entry: Id,
    terminals: z.strictObject({ success: Ids, exception: Ids, failure: Ids, cancelled: Ids }),
    loops: z.array(z.never()),
    parallelRegions: z.array(
      z.strictObject({
        split: Id,
        join: Id,
        branches: Ids,
        policy: z.enum(CANONICAL_ENUMS.JoinPolicy),
        n: z.int().nullable(),
        onRemaining: z.enum(['CANCEL', 'CONTINUE']).nullable(),
        failurePolicy: z.enum(['FAIL_FAST', 'WAIT_ALL']),
      }),
    ),
    topologicalOrder: Ids,
  }),
  checkpoints: z.array(
    z.strictObject({
      kind: z.enum([
        'RUN_START',
        'CONTROLLED_APPROVAL',
        'QUALIFICATION_DECISION',
        'EXTERNAL_APPLICATION',
      ]),
      nodes: Ids,
    }),
  ),
  onMaterialContextChange: z
    .strictObject({
      action: z.enum(['HOLD_AFFECTED_CONTROLLED_TRANSITION', 'ROUTE_TO_CONTEXT_REVIEW']),
      retainPriorEvidenceAndDecisions: z.literal(true),
      replan: z.literal('AUTHORIZED_POLICY_DISPOSITION'),
    })
    .nullable(),
  restrictionPolicy: Open.nullable(),
  decisionAuthority: z
    .strictObject({
      mode: z.enum(CANONICAL_ENUMS.DecisionAuthorityMode),
      actionRef: z.string(),
      actionHash: Sha256Schema,
      requires: z.array(Token),
      externalEffectClaim: z.enum(['NONE', 'CONFIRMED_BY_ADAPTER_READBACK']),
      externalAdapterRef: z.string().nullable(),
      consumingProcess: z.string().nullable(),
    })
    .nullable(),
  completion: z.strictObject({
    requireAllApplicableExecutionGateObligations: z.literal(true),
    requireFinalDecisionAcknowledgment: z.boolean(),
    requireLinkedOngoingConditionsWithOwnerAndDueDate: z.boolean(),
    fullQualificationOutcome: z.string().nullable(),
    restrictedQualificationOutcome: z.string().nullable(),
    exceptionGrantsQualification: z.literal(false),
    retainOpenFindingAndFollowUp: z.boolean(),
  }),
  changeResponsePolicy: Open.nullable(),
  effectivity: z
    .strictObject({
      effectiveFrom: z.string().nullable(),
      effectiveUntil: z.string().nullable(),
      applicability: IRExprSchema.nullable(),
      supersedes: z.string().nullable(),
    })
    .nullable(),
  exceptions: z.array(
    z.strictObject({
      id: Id,
      classification: z.enum(CANONICAL_ENUMS.DeviationClassification),
      severity: z.enum(['MINOR', 'MAJOR', 'CRITICAL']),
      handler: Id,
      raiseDeviation: z.boolean(),
      waiver: z
        .strictObject({ permits: Ids, approverRole: Id, maxDuration: z.string() })
        .nullable(),
    }),
  ),
  sla: z
    .strictObject({ target: z.string().nullable(), escalations: z.array(z.unknown()) })
    .nullable(),
  labels: z.strictObject({
    defaultLocale: z.string(),
    defaults: z.record(z.string(), z.string()),
    bundles: z.record(z.string(), z.record(z.string(), z.string())),
  }),
  provenance: z.array(IRProvenanceEntrySchema),
  dependencies: DependencyLockfileSchema,
  requiredRuntimeFeatures: z.array(z.string()),
  hashes: IRHashesSchema,
});

export type ProcedureIR = z.infer<typeof ProcedureIRSchema>;
export type IRNode = z.infer<typeof IRNodeSchema>;
export type IREdge = z.infer<typeof IREdgeSchema>;
export type IROutcome = z.infer<typeof IROutcomeSchema>;
export type IRRuleSet = z.infer<typeof IRRuleSetSchema>;
export type IRObligation = z.infer<typeof IRObligationSchema>;
export type IREvidenceRequirement = z.infer<typeof IREvidenceRequirementSchema>;
export type IRProvenanceEntry = z.infer<typeof IRProvenanceEntrySchema>;
export type DependencyLockfile = z.infer<typeof DependencyLockfileSchema>;
export type IRHashes = z.infer<typeof IRHashesSchema>;
