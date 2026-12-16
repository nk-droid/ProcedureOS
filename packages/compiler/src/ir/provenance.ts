import type { Diagnostic, ProvenanceRef, RangeResolver } from '@procedureos/pdl';
import { compilerDiagnostic } from '../diagnostics.js';
import type { NormalizedProcedure } from '../normalize/normalize.js';
import type { ResolutionEnvironment } from '../resolve/environment.js';
import type { IRProvenanceEntry } from './ir.schema.js';

/**
 * Clause provenance (CMP-012, S06-DR-062, T06-031): element `provenance` and
 * `metadata.sourceMap` entries become IR `provenance[]`, one entry per element. Anchors are
 * checked against the IF-11 anchor index when the environment supplies one. No i18n in R1.
 */

type Target = IRProvenanceEntry['target'];
const CLAUSE = 'source-clause:';
const CONFIG = 'config:';

function refs(value: unknown): ProvenanceRef[] {
  if (value === undefined) return [];
  return (Array.isArray(value) ? value : [value]) as ProvenanceRef[];
}

export function analyzeProvenance(
  model: NormalizedProcedure,
  env: ResolutionEnvironment,
  purpose: 'DRAFT' | 'PUBLICATION' | 'PREVIEW',
  sourceMap?: RangeResolver,
): { readonly entries: IRProvenanceEntry[]; readonly diagnostics: Diagnostic[] } {
  const document = model.document;
  const diagnostics: Diagnostic[] = [];
  const entries: IRProvenanceEntry[] = [];
  const at = (pointer: string) => ({ pointer, ...(sourceMap === undefined ? {} : { sourceMap }) });

  const add = (target: Target, value: unknown, refsPointer: string) => {
    const list = refs(value);
    if (list.length === 0) return;
    const entry: IRProvenanceEntry = {
      id: `${target.kind}:${target.id}`,
      target,
      clauses: [],
      config: null,
      grounding: 'AUTHOR',
      extractionItemId: null,
    };
    list.forEach((ref, index) => {
      const pointer = Array.isArray(value) ? `${refsPointer}/${String(index)}` : refsPointer;
      if (typeof ref === 'string' && ref.startsWith(CONFIG)) {
        entry.config ??= ref.slice(CONFIG.length);
        return;
      }
      const object = typeof ref === 'string' ? null : ref;
      const anchor = (object?.clause ?? (ref as string)).slice(CLAUSE.length);
      const known = env.anchors?.get(anchor);
      const span = object?.span ?? null;
      entry.clauses.push({
        anchor,
        snapshotId: object?.snapshot ?? known?.snapshotId ?? null,
        span: span === null ? null : { start: span.start, end: span.end },
      });
      if (object?.grounding !== undefined && entry.grounding === 'AUTHOR') {
        entry.grounding = object.grounding;
      }
      entry.extractionItemId ??= object?.extractionItem ?? null;
      if (env.anchors === null) return;
      if (known === undefined) {
        diagnostics.push(
          compilerDiagnostic('PROVENANCE_ANCHOR_UNKNOWN', {
            ...at(pointer),
            params: { anchor },
            severity: purpose === 'PUBLICATION' ? 'ERROR' : 'WARNING',
          }),
        );
      } else if (span !== null && (span.end > known.length || span.start > span.end)) {
        diagnostics.push(
          compilerDiagnostic('PROVENANCE_SPAN_INVALID', {
            ...at(`${pointer}/span`),
            params: { anchor, start: span.start, end: span.end, length: known.length },
          }),
        );
      }
    });
    entries.push(entry);
  };

  for (const node of model.nodes) {
    const target = { kind: 'node' as const, id: node.id, pointer: node.pointer };
    add(target, node.source.provenance, `${node.pointer}/provenance`);
  }
  for (const edge of model.edges) {
    const target = { kind: 'edge' as const, id: edge.id, pointer: edge.pointer };
    add(target, edge.source.provenance, `${edge.pointer}/provenance`);
  }
  const rules = document.decisionRules;
  if (rules !== undefined) {
    const target = { kind: 'policy' as const, id: 'decisionRules', pointer: '/decisionRules' };
    add(target, rules.provenance, '/decisionRules/provenance');
    for (const rule of model.decisionRules?.rules ?? []) {
      const source = rules.rules.find((r) => r.id === rule.id);
      const target = { kind: 'rule' as const, id: rule.id, pointer: rule.pointer };
      add(target, source?.provenance, `${rule.pointer}/provenance`);
    }
  }
  for (const [id, obligation] of Object.entries(document.obligations ?? {})) {
    const pointer = `/obligations/${id}`;
    add({ kind: 'obligation', id, pointer }, obligation.provenance, `${pointer}/provenance`);
  }
  for (const [name, input] of Object.entries(document.inputs ?? {})) {
    const pointer = `/inputs/${name}`;
    add({ kind: 'input', id: name, pointer }, input.provenance, `${pointer}/provenance`);
  }
  (document.metadata?.sourceMap?.entries ?? []).forEach((entry, index) => {
    const target = { kind: 'field' as const, id: entry.pointer, pointer: entry.pointer };
    add(target, entry.clauses, `/metadata/sourceMap/entries/${String(index)}/clauses`);
  });
  entries.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { entries, diagnostics };
}
