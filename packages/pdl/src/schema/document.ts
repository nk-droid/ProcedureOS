import { z } from '../common/zod.js';
import { checkNotRoot, ContextContractSchema, ContextFactsSchema } from './context.js';
import { DecisionRulesSchema } from './decision-rules.js';
import { EvidenceContractsSchema } from './evidence.js';
import { ExceptionsSchema, FeaturesSchema, SlaSchema } from './exceptions.js';
import { FormsSchema } from './forms.js';
import { I18nSchema } from './i18n.js';
import { ImportsSchema } from './imports.js';
import { InputsSchema, OutputsSchema, VariablesSchema } from './io.js';
import { MetadataSchema } from './metadata.js';
import { StepsSchema } from './nodes/index.js';
import { ObligationsSchema } from './obligations.js';
import { PoliciesSchema } from './policies.js';
import {
  ChangeResponsePolicySchema,
  CheckpointDeclSchema,
  CompletionSchema,
  DecisionAuthoritySchema,
  EffectivitySchema,
  OnMaterialContextChangeSchema,
  RestrictionPolicySchema,
} from './qualification.js';
import {
  addPdlIssue,
  closedObject,
  DescriptionSchema,
  DomainSchema,
  ExprSchema,
  extensibleObject,
  isJsonObject,
  LabelSchema,
  ProcedureKeySchema,
  SemVerSchema,
  versionedRefSchema,
} from './refine.js';
import { RolesSchema } from './roles.js';
import { TransitionsSchema } from './transitions.js';

/** The PDL v1.1 document (design §4.1.1, §4.1.4, §4.1.5, S06-DR-006, S06-DR-007, T06-005). */

export const PDL_SCHEMA_VERSION = '1.1';

/** Bound once per evaluation by the runtime (§4.1.4); both values are fixed in 1.1. */
export const EvaluationContextSchema = closedObject({
  evaluationTime: closedObject({
    type: z.literal('datetime_utc'),
    source: z.literal('trusted_runtime_per_evaluation'),
  }),
  retryAndReplay: z.literal('reuse_recorded_evaluation_time'),
});

/** §4.1.5; the kind and its required dimensions are resolved against imported packages. */
export const QualificationScopeSchema = closedObject({
  kind: z.string().min(1).max(128),
  bindings: z.record(z.string().min(1).max(64), ExprSchema),
  missingDimension: z.literal('require_identity_review'),
  broadening: z.literal('explicit_reviewed_scope_version_only'),
  membership: closedObject({ ref: versionedRefSchema(['schema']) }).optional(),
});

/** Local `schema:` definitions (TypeSchemaDef) are checked against packages by the resolver. */
const LocalSchemasSchema = z.array(z.record(z.string(), z.unknown())).max(50);

const FRAGMENT_SHAPE = {
  schemaVersion: z.literal(PDL_SCHEMA_VERSION),
  key: ProcedureKeySchema,
  releaseVersion: SemVerSchema.optional(),
  name: LabelSchema.optional(),
  description: DescriptionSchema.optional(),
  domain: DomainSchema.optional(),
  imports: ImportsSchema.optional(),
  inputs: InputsSchema.optional(),
  outputs: OutputsSchema.optional(),
  variables: VariablesSchema.optional(),
  evaluationContext: EvaluationContextSchema.optional(),
  qualificationScope: QualificationScopeSchema.optional(),
  roles: RolesSchema.optional(),
  policies: PoliciesSchema.optional(),
  contextContract: ContextContractSchema.optional(),
  contextFacts: ContextFactsSchema.optional(),
  decisionRules: DecisionRulesSchema.optional(),
  obligations: ObligationsSchema.optional(),
  restrictionPolicy: RestrictionPolicySchema.optional(),
  revalidationCheckpoints: z.array(CheckpointDeclSchema).max(20).optional(),
  onMaterialContextChange: OnMaterialContextChangeSchema.optional(),
  decisionAuthority: DecisionAuthoritySchema.optional(),
  completion: CompletionSchema.optional(),
  changeResponsePolicy: ChangeResponsePolicySchema.optional(),
  effectivity: EffectivitySchema.optional(),
  steps: StepsSchema.optional(),
  transitions: TransitionsSchema.optional(),
  evidenceContracts: EvidenceContractsSchema.optional(),
  forms: FormsSchema.optional(),
  schemas: LocalSchemasSchema.optional(),
  exceptions: ExceptionsSchema.optional(),
  sla: SlaSchema.optional(),
  features: FeaturesSchema.optional(),
  metadata: MetadataSchema.optional(),
  i18n: I18nSchema.optional(),
};

/** The blocks of a document in reading order, as the schema lists them. */
export const DOCUMENT_FIELDS: readonly string[] = Object.keys(FRAGMENT_SHAPE);

/** Fields `FULL` mode requires on top of `schemaVersion` and `key` (S06-DR-007). */
export const FULL_REQUIRED_FIELDS = [
  'releaseVersion',
  'name',
  'description',
  'domain',
  'steps',
  'transitions',
  'completion',
] as const;

const FULL_SHAPE = {
  ...FRAGMENT_SHAPE,
  releaseVersion: SemVerSchema,
  name: LabelSchema,
  description: DescriptionSchema,
  domain: DomainSchema,
  steps: StepsSchema.min(2),
  transitions: TransitionsSchema,
  completion: CompletionSchema,
};

type DocumentLike = Readonly<Record<string, unknown>> & {
  readonly decisionRules?: { readonly output?: { readonly name?: string } } | undefined;
  readonly contextFacts?: Readonly<Record<string, unknown>> | undefined;
};

/** Cross-block presence rules of design §4.1.1 and the decision-output root name. */
const documentRules = z.superRefine<DocumentLike>(
  (document, ctx) => {
    if (!isJsonObject(document)) return;
    const has = (field: string) => document[field] !== undefined;
    if ((has('contextContract') || has('decisionRules')) && !has('evaluationContext')) {
      addPdlIssue(
        ctx,
        'REQUIRED_FIELD_MISSING',
        'A procedure with a context contract or decision rules declares "evaluationContext".',
        ['evaluationContext'],
      );
    }
    if (has('contextFacts') && !has('contextContract')) {
      addPdlIssue(ctx, 'REQUIRED_FIELD_MISSING', 'Context facts need a "contextContract".', [
        'contextContract',
      ]);
    }
    if (has('contextContract') && !has('onMaterialContextChange')) {
      addPdlIssue(
        ctx,
        'REQUIRED_FIELD_MISSING',
        'A context contract needs "onMaterialContextChange".',
        ['onMaterialContextChange'],
      );
    }
    const output = document.decisionRules?.output?.name;
    if (typeof output === 'string') {
      const path = ['decisionRules', 'output', 'name'];
      checkNotRoot(ctx, output, path);
      if (document.contextFacts !== undefined && Object.hasOwn(document.contextFacts, output)) {
        addPdlIssue(ctx, 'DUPLICATE_IDENTIFIER', `"${output}" is also a context fact.`, path, {
          id: output,
          namespace: 'expression roots',
        });
      }
    }
  },
  // Cross-block rules run even when a block is invalid, so all problems surface at once.
  { when: () => true },
);

/** A procedure validated in `FULL` mode. */
export const PdlDocumentSchema = extensibleObject(FULL_SHAPE).check(documentRules);
export type PdlDocument = z.output<typeof PdlDocumentSchema>;

/** An excerpt or template validated in `FRAGMENT` mode. */
export const PdlFragmentSchema = extensibleObject(FRAGMENT_SHAPE).check(documentRules);
export type PdlFragment = z.output<typeof PdlFragmentSchema>;

export type PdlSchemaMode = 'FULL' | 'FRAGMENT';

export function pdlDocumentSchema(mode: PdlSchemaMode) {
  return mode === 'FULL' ? PdlDocumentSchema : PdlFragmentSchema;
}
