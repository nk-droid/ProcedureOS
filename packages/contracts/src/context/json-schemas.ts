import { z } from 'zod';
import { ContextContractV1 } from './contract.js';
import { ContextDeclarationV1 } from './declaration.js';
import { CONTEXT_EVENTS } from './events.js';
import { FactSchemaV1 } from './fact-schema.js';
import { ContextRegistrySnapshotV1 } from './registry.js';

/**
 * JSON Schema (draft 2020-12) of the published context models and event payloads (IF-14). Pure:
 * computed from the Zod schemas on each call. Cross-field rules (refinements) are not expressible
 * in JSON Schema; consumers that need them use the Zod schemas.
 */
export type JsonSchemaDocument = Record<string, unknown>;

const toJson = (schema: z.ZodType): JsonSchemaDocument =>
  z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' });

/** Model schemas, keyed by model name. */
export function contextModelJsonSchemas(): Record<string, JsonSchemaDocument> {
  return {
    ContextContractV1: toJson(ContextContractV1),
    ContextDeclarationV1: toJson(ContextDeclarationV1),
    ContextRegistrySnapshotV1: toJson(ContextRegistrySnapshotV1),
    FactSchemaV1: toJson(FactSchemaV1),
  };
}

/** Event `data` schemas, keyed `<type>@<schemaVersion>`. */
export function contextEventJsonSchemas(): Record<string, JsonSchemaDocument> {
  return Object.fromEntries(CONTEXT_EVENTS.map((event) => [event.key, toJson(event.data)]));
}
