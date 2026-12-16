import { COMPILER_DIAGNOSTICS, COMPILER_VERSION } from '@procedureos/compiler';
import { DiagnosticCatalogView, GetDiagnosticCatalogParams } from '@procedureos/contracts';
import type { DiagnosticCatalogEntry } from '@procedureos/contracts';
import { defineQuery } from '@procedureos/kernel';
import { PDL_DIAGNOSTICS, docsAnchorFor, type DiagnosticDefinition } from '@procedureos/pdl';
import { compilerCatalogResource } from '../views.js';

const entryOf = (d: DiagnosticDefinition): DiagnosticCatalogEntry => ({
  code: d.code,
  severity: d.severity,
  stage: d.stage,
  suppressible: d.suppressible,
  requirementRefs: [...d.requirementRefs],
  messageKey: `pos.compiler.${d.code}`,
  defaultMessage: d.message,
  fixHint: d.fix,
  docsAnchor: docsAnchorFor(d.code),
});

/** Every code the parser and the compiler emit, sorted by code (design §4.8). */
export const DIAGNOSTIC_CATALOG: readonly DiagnosticCatalogEntry[] = [
  ...Object.values<DiagnosticDefinition>(PDL_DIAGNOSTICS),
  ...Object.values<DiagnosticDefinition>(COMPILER_DIAGNOSTICS),
]
  .map(entryOf)
  .sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));

/** `getDiagnosticCatalog` (S06 design §4.9; T06-036): the catalogue for clients and docs links. */
export function getDiagnosticCatalogQuery() {
  return defineQuery({
    name: 'getDiagnosticCatalog',
    params: GetDiagnosticCatalogParams,
    kind: 'GET',
    result: DiagnosticCatalogView,
    permission: 'procedure.read',
    readPermission: 'procedure.read',

    resource(_tx, _params, ctx) {
      return Promise.resolve(compilerCatalogResource(ctx.receivedAt));
    },

    handler() {
      return Promise.resolve({
        compilerVersion: COMPILER_VERSION,
        entries: [...DIAGNOSTIC_CATALOG],
      });
    },
  });
}
