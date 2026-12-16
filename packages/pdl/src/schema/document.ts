import { DOCUMENT_LIMITS } from '../common/limits.js';
import { z } from '../common/zod.js';
import { I18nSchema } from './i18n.js';
import { ImportsSchema } from './imports.js';
import { InputsSchema, OutputsSchema, VariablesSchema } from './io.js';
import { MetadataSchema } from './metadata.js';
import { PoliciesSchema } from './policies.js';
import {
  addPdlIssue,
  boundedArray,
  closedObject,
  DescriptionSchema,
  DomainSchema,
  ExprSchema,
  extensibleObject,
  idRecord,
  LabelSchema,
  ProcedureKeySchema,
  SemVerSchema,
  versionedRefSchema,
} from './refine.js';
import { RolesSchema } from './roles.js';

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

/**
 * Sections whose full schemas come with T06-006 (steps, transitions), T06-007 (context, rules,
 * obligations, checkpoints, authority, completion, change response) and T06-008 (evidence,
 * forms, schemas, exceptions, SLA, features). Here only their container shape and limits apply.
 */
const Section = z.record(z.string(), z.unknown());
const StepsSchema = boundedArray(z.unknown(), DOCUMENT_LIMITS.nodes);
const TransitionsSchema = boundedArray(z.unknown(), DOCUMENT_LIMITS.transitions);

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
  contextContract: Section.optional(),
  contextFacts: idRecord(z.unknown(), DOCUMENT_LIMITS.inputs).optional(),
  decisionRules: Section.optional(),
  obligations: idRecord(z.unknown(), DOCUMENT_LIMITS.obligations).optional(),
  restrictionPolicy: Section.optional(),
  revalidationCheckpoints: z.array(z.unknown()).optional(),
  onMaterialContextChange: Section.optional(),
  decisionAuthority: Section.optional(),
  completion: Section.optional(),
  changeResponsePolicy: Section.optional(),
  effectivity: Section.optional(),
  steps: StepsSchema.optional(),
  transitions: TransitionsSchema.optional(),
  evidenceContracts: boundedArray(z.unknown(), DOCUMENT_LIMITS.inlineEvidenceContracts).optional(),
  forms: boundedArray(z.unknown(), DOCUMENT_LIMITS.forms).optional(),
  schemas: boundedArray(z.unknown(), 50).optional(),
  exceptions: idRecord(z.unknown(), DOCUMENT_LIMITS.exceptions).optional(),
  sla: Section.optional(),
  features: z.array(z.string()).optional(),
  metadata: MetadataSchema.optional(),
  i18n: I18nSchema.optional(),
};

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
  steps: StepsSchema,
  transitions: TransitionsSchema,
  completion: Section,
};

const documentRules = z.superRefine<Readonly<Record<string, unknown>>>((document, ctx) => {
  const needsContext =
    document['contextContract'] !== undefined || document['decisionRules'] !== undefined;
  if (needsContext && document['evaluationContext'] === undefined) {
    addPdlIssue(
      ctx,
      'REQUIRED_FIELD_MISSING',
      'A procedure with a context contract or decision rules declares "evaluationContext".',
      ['evaluationContext'],
    );
  }
});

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
