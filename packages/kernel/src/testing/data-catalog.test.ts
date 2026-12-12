import { FlagSetAuditPayload } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AuditPayloadRegistry } from '../audit/payload-registry.js';
import { FlagRegistry } from '../flags/define-flag.js';
import { setFeatureFlagCommand } from '../flags/set-feature-flag.js';
import {
  auditStoreCatalogProblems,
  loadDataCatalog,
  restrictedAuditPayloadFields,
  restrictedColumns,
  schemaFieldPaths,
} from './data-catalog.js';

// S02-AC-019 (part), S02-DR-077: registered audit payload schemas carry no RESTRICTED field.
const catalog = loadDataCatalog();

describe('data catalog cross-check', () => {
  it('reads the catalog and finds its RESTRICTED columns', () => {
    expect(restrictedColumns(catalog)).toContain('step_inputs.restricted_payload');
  });

  it('keeps the audit store free of RESTRICTED columns and append-only', () => {
    expect(auditStoreCatalogProblems(catalog)).toEqual([]);
  });

  it('walks nested, optional, array and union fields of a payload schema', () => {
    const schema = z.strictObject({
      principal: z.object({ id: z.string() }).optional(),
      items: z.array(z.object({ name: z.string() })),
      value: z.union([z.object({ flag: z.boolean() }), z.null()]),
      extra: z.record(z.string(), z.object({ note: z.string() })),
    });

    expect(schemaFieldPaths(schema)).toEqual([
      'extra',
      'extra.*.note',
      'items',
      'items[].name',
      'principal',
      'principal.id',
      'value',
      'value.flag',
    ]);
  });

  it('flags a payload field named like a RESTRICTED column (negative control)', () => {
    const payloads = new AuditPayloadRegistry();
    payloads.register(
      'matrix.leak',
      z.strictObject({ step: z.object({ restrictedPayload: z.string() }) }),
    );

    expect(restrictedAuditPayloadFields(payloads, catalog)).toEqual([
      {
        schema: 'matrix.leak@1',
        field: 'step.restrictedPayload',
        column: 'step_inputs.restricted_payload',
      },
    ]);
  });

  it('finds no RESTRICTED field in the kernel audit payloads', () => {
    const payloads = new AuditPayloadRegistry();
    setFeatureFlagCommand({ flags: new FlagRegistry().seal(), payloads });

    expect(payloads.entries().map(([key]) => key)).toEqual(['kernel.flag.set@1']);
    expect(schemaFieldPaths(FlagSetAuditPayload)).toContain('reason');
    expect(restrictedAuditPayloadFields(payloads, catalog)).toEqual([]);
  });
});
