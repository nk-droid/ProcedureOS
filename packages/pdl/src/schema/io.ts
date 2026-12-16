import { DOCUMENT_LIMITS } from '../common/limits.js';
import { z } from '../common/zod.js';
import { ProvenanceRefSchema } from './metadata.js';
import {
  closedObject,
  DescriptionSchema,
  ExprSchema,
  extensibleObject,
  idRecord,
  JsonSchema,
  LabelSchema,
} from './refine.js';
import { checkTypedDecl, EnumValuesSchema, FieldsSchema, TypeRefSchema } from './types.js';

/** Inputs, outputs and variables (design §4.1.3, T06-005). */

export const SENSITIVITY_LEVELS = ['PUBLIC', 'INTERNAL', 'CONFIDENTIAL', 'RESTRICTED'] as const;
export const SensitivitySchema = z.enum(SENSITIVITY_LEVELS);
export type Sensitivity = z.output<typeof SensitivitySchema>;

const DECIMAL_STRING = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
const DecimalStringSchema = z.string().regex(DECIMAL_STRING);

export const InputConstraintsSchema = closedObject({
  minLength: z.int().min(0).max(4096).optional(),
  maxLength: z.int().min(0).max(4096).optional(),
  /** Validated as a safe pattern by the expression stage (REGEX_INVALID). */
  pattern: z.string().min(1).max(500).optional(),
  min: DecimalStringSchema.optional(),
  max: DecimalStringSchema.optional(),
  maxItems: z.int().min(0).max(1000).optional(),
});

const typed = {
  type: TypeRefSchema,
  values: EnumValuesSchema.optional(),
  fields: FieldsSchema.optional(),
  label: LabelSchema.optional(),
  description: DescriptionSchema.optional(),
};

export const InputDeclSchema = extensibleObject({
  ...typed,
  required: z.boolean().optional(),
  nullable: z.boolean().optional(),
  default: JsonSchema.optional(),
  sensitivity: SensitivitySchema.optional(),
  constraints: InputConstraintsSchema.optional(),
  provenance: z.array(ProvenanceRefSchema).max(50).optional(),
}).check(
  z.superRefine((decl, ctx) => {
    checkTypedDecl(decl, ctx, 'default');
  }),
);
export type InputDecl = z.output<typeof InputDeclSchema>;

export const OutputDeclSchema = extensibleObject({
  ...typed,
  from: ExprSchema,
  required: z.boolean().optional(),
}).check(
  z.superRefine((decl, ctx) => {
    checkTypedDecl(decl, ctx);
  }),
);
export type OutputDecl = z.output<typeof OutputDeclSchema>;

export const VariableDeclSchema = extensibleObject({
  ...typed,
  nullable: z.boolean().optional(),
  initial: JsonSchema.optional(),
  sensitivity: SensitivitySchema.optional(),
}).check(
  z.superRefine((decl, ctx) => {
    checkTypedDecl(decl, ctx, 'initial');
  }),
);
export type VariableDecl = z.output<typeof VariableDeclSchema>;

export const InputsSchema = idRecord(InputDeclSchema, DOCUMENT_LIMITS.inputs);
export const OutputsSchema = idRecord(OutputDeclSchema, DOCUMENT_LIMITS.outputs);
export const VariablesSchema = idRecord(VariableDeclSchema, DOCUMENT_LIMITS.variables);
