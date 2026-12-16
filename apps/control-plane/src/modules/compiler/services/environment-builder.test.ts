import { SCOPED_QUALITY_CONTEXT_SCHEMA_V1 } from '@procedureos/contracts';
import type { TenantId, Tx } from '@procedureos/contracts';
import { DomainRejection } from '@procedureos/kernel';
import { describe, expect, it } from 'vitest';
import { buildEnvironment } from './environment-builder.js';
import { compileResultOf, createdByOf, dependencyOf } from './compile-service.js';

/** T06-036 (T06-034 folded in): the environment builder and the port mapping. */
const tx = {} as Tx;
const tenant = 'ten_01J9ZQ4X8M2K7R5T3V6W9Y0A1B' as TenantId;
const ref = SCOPED_QUALITY_CONTEXT_SCHEMA_V1.ref;
const document = {
  contextFacts: { quality: { type: ref, fields: {} } },
  decisionRules: { output: { type: 'schema:unknown-route@1.0.0' } },
};
const source = {
  getFactSchema: (_tx: Tx, _tenant: TenantId, wanted: string) =>
    Promise.resolve(wanted === ref ? SCOPED_QUALITY_CONTEXT_SCHEMA_V1 : null),
};

describe('buildEnvironment', () => {
  it('maps known fact schemas and leaves unknown refs to the compiler', async () => {
    const built = await buildEnvironment(tx, tenant, document, source);
    expect(Object.keys(built.environment.factSchemas)).toEqual([ref]);
    expect(built.environment.factSchemas[ref]?.content.fields['state']).toEqual({
      type: 'enum',
      nullable: false,
      values: ['known', 'unknown', 'stale', 'conflict'],
    });
    const again = await buildEnvironment(tx, tenant, document, source);
    expect(again.digest).toBe(built.digest);
    const none = await buildEnvironment(tx, tenant, document, undefined);
    expect(none.digest).not.toBe(built.digest);
  });

  it('turns a failing registry into DEPENDENCY_UNAVAILABLE', async () => {
    const down = { getFactSchema: () => Promise.reject(new Error('registry down')) };
    const error: unknown = await buildEnvironment(tx, tenant, document, down).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(DomainRejection);
    expect((error as DomainRejection).code).toBe('DEPENDENCY_UNAVAILABLE');
  });
});

describe('port mapping', () => {
  it('splits refs for the dependency gate and names principals', () => {
    expect(
      dependencyOf({ ref: 'schema:a.b@1.2.3', kind: 'schema', contentHash: 'sha256:x' }),
    ).toEqual({ kind: 'schema', key: 'a.b', version: '1.2.3', hash: 'sha256:x' });
    expect(createdByOf({ type: 'USER', accountId: '557058:a' })).toBe('user:557058:a');
    expect(createdByOf({ type: 'SYSTEM_JOB', jobKey: 'compile' })).toBe('job:compile');
  });

  it('reports HINT diagnostics as INFO and no IR hash on failure', () => {
    const result = compileResultOf({
      id: 'cmp_01J9ZQ4X8M2K7R5T3V6W9Y0A1B',
      procedureId: null,
      draftId: null,
      draftRevision: null,
      purpose: 'PUBLICATION',
      status: 'FAILED',
      compilerVersion: '0.1.0',
      irVersion: null,
      optionsHash: 'sha256:o',
      sourceHash: null,
      semanticHash: null,
      irHash: null,
      artifactHash: null,
      counts: { error: 1, warning: 0, info: 0, hint: 1 },
      diagnostics: [
        {
          code: 'STYLE',
          severity: 'HINT',
          stage: 'SCHEMA',
          message: 'm',
          pointer: '/steps',
          fixHint: null,
          docsAnchor: 'docs/COMPILER.md#style',
        },
      ],
      diagnosticsTotal: 1,
      diagnosticsTruncated: false,
      ir: null,
      resolvedDependencies: [],
      durationMs: 1,
      createdAt: '2026-12-16T10:00:00.000Z',
    });
    expect(result).toMatchObject({
      irHash: '',
      irSchemaVersion: '1.0.0',
      ir: null,
      errorCount: 1,
      diagnostics: [{ code: 'STYLE', severity: 'INFO', path: '/steps' }],
    });
  });
});
