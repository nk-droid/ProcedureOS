import {
  ExternalValuesForQuery,
  ResolveScopeDimensionsQuery,
  ResolveSubjectQuery,
  contextIssuesOf,
  normalizeExternalValue,
} from '@procedureos/contracts';
import type {
  DimensionResolution,
  ExternalValuesResult,
  ScopeResolution,
  SubjectResolutionResult,
  TenantId,
  Tx,
} from '@procedureos/contracts';
import type { z } from 'zod';
import { externalValuesOf, resolveRows } from '../domain/resolution.js';
import { listByCanonical, lookupByExternalValue } from '../infra/subject-mapping-repository.js';
import { contextValidationRejection } from './context-registry.js';

/**
 * The `SubjectResolution` port (IF-17, S05 design §4.6) for S13 and the resolver: time-aware,
 * establishing-only identity resolution over the tenant's subject mappings (S05-DR-051 – -057).
 * Pure reads; the caller authorizes (`qualification.read`) and supplies the evaluation time.
 */

export type StableIdOption = {
  /** The value comes from a binding's stable-ID field: it is the canonical ID (S05-DR-052). */
  readonly stableIdExact?: boolean;
};

function parse<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw contextValidationRejection(contextIssuesOf(parsed.error), ['payload']);
  }
  return parsed.data;
}

export class SubjectResolution {
  /** Resolves one external value of one canonical kind at `query.at`. */
  async resolveSubject(
    tx: Tx,
    tenantId: TenantId,
    input: ResolveSubjectQuery,
    options: StableIdOption = {},
  ): Promise<SubjectResolutionResult> {
    const query = parse(ResolveSubjectQuery, input);
    const rows = await lookupByExternalValue(
      tx,
      tenantId,
      {
        canonicalKind: query.canonicalKind,
        externalSystem: query.externalSystem,
        externalRefType: query.externalRefType,
        externalFieldKey: query.externalFieldKey,
        externalValue: query.externalValue,
      },
      query.at,
    );
    return resolveRows(
      rows,
      query.at,
      options.stableIdExact === true
        ? { stableIdValue: normalizeExternalValue(query.externalValue) }
        : {},
    );
  }

  /**
   * Resolves each scope dimension independently: a given canonical ID stands as is; an external
   * value resolves through the mappings; neither is `UNMAPPED`. `resolved` when every dimension
   * is `RESOLVED`.
   */
  async resolveScopeDimensions(
    tx: Tx,
    tenantId: TenantId,
    input: ResolveScopeDimensionsQuery,
  ): Promise<ScopeResolution> {
    const query = parse(ResolveScopeDimensionsQuery, input);
    const dimensions: DimensionResolution[] = [];
    for (const d of query.dimensions) {
      if (d.canonicalId !== undefined) {
        dimensions.push({
          dimension: d.dimension,
          state: 'RESOLVED',
          canonicalId: d.canonicalId,
          mappingIds: [],
          mappingVersions: [],
        });
        continue;
      }
      if (d.external === undefined) {
        dimensions.push({
          dimension: d.dimension,
          state: 'UNMAPPED',
          canonicalId: null,
          mappingIds: [],
          mappingVersions: [],
        });
        continue;
      }
      const result = await this.resolveSubject(tx, tenantId, {
        canonicalKind: d.canonicalKind,
        externalSystem: d.external.system,
        externalRefType: d.external.refType,
        ...(d.external.fieldKey === undefined ? {} : { externalFieldKey: d.external.fieldKey }),
        externalValue: d.external.value,
        at: query.at,
      });
      dimensions.push({
        dimension: d.dimension,
        state: result.state,
        canonicalId: result.state === 'RESOLVED' ? (result.canonicalIds[0] ?? null) : null,
        mappingIds: result.mappings.map((m) => m.id),
        mappingVersions: result.mappings.map((m) => m.version),
      });
    }
    return { dimensions, resolved: dimensions.every((d) => d.state === 'RESOLVED') };
  }

  /** The external values that stand for a canonical subject at `query.at`. */
  async externalValuesFor(
    tx: Tx,
    tenantId: TenantId,
    input: ExternalValuesForQuery,
    options: StableIdOption = {},
  ): Promise<ExternalValuesResult> {
    const query = parse(ExternalValuesForQuery, input);
    const rows = await listByCanonical(
      tx,
      tenantId,
      {
        canonicalKind: query.canonicalKind,
        canonicalId: query.canonicalId,
        externalSystem: query.externalSystem,
        externalRefType: query.externalRefType,
        externalFieldKey: query.externalFieldKey,
      },
      query.at,
    );
    return externalValuesOf(
      rows,
      query.at,
      options.stableIdExact === true ? { stableId: query.canonicalId } : {},
    );
  }
}
