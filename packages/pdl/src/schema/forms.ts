import { DOCUMENT_LIMITS } from '../common/limits.js';
import { z } from '../common/zod.js';
import { InputConstraintsSchema } from './io.js';
import {
  checkUnique,
  ExprSchema,
  extensibleObject,
  IdSchema,
  LabelSchema,
  SemVerSchema,
} from './refine.js';
import { checkTypedDecl, EnumValuesSchema, FieldsSchema, TypeRefSchema } from './types.js';

/** Forms (design §4.1.17, T06-008); S11 renders them. */

export const FormFieldSchema = extensibleObject({
  key: IdSchema,
  type: TypeRefSchema,
  values: EnumValuesSchema.optional(),
  fields: FieldsSchema.optional(),
  required: z.boolean().optional(),
  label: LabelSchema,
  help: z.string().max(2_000).optional(),
  validation: InputConstraintsSchema.optional(),
  visibleWhen: ExprSchema.optional(),
}).check(
  z.superRefine((field, ctx) => {
    checkTypedDecl(field, ctx);
  }),
);

export const FormDefSchema = extensibleObject({
  id: IdSchema,
  version: SemVerSchema.optional(),
  title: LabelSchema.optional(),
  fields: z
    .array(FormFieldSchema)
    .min(1)
    .max(DOCUMENT_LIMITS.fieldsPerForm)
    .check(
      z.superRefine((fields, ctx) => {
        checkUnique(ctx, fields, (field) => field.key, 'key', 'form fields');
      }),
    ),
});
export type FormDef = z.output<typeof FormDefSchema>;

export const FormsSchema = z
  .array(FormDefSchema)
  .max(DOCUMENT_LIMITS.forms)
  .check(
    z.superRefine((forms, ctx) => {
      checkUnique(ctx, forms, (form) => form.id, 'id', 'forms');
    }),
  );
