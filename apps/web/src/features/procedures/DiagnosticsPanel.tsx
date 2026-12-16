import { useId } from 'react';
import type { CompilerDiagnosticView, PrefixedId } from '@procedureos/contracts';
import { EmptyState } from '@procedureos/ui-kit';
import { Msg } from '../../app/i18n/Msg.js';
import type { MessageId } from '../../app/i18n/messages.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { DataBoundary } from '../../app/state/DataBoundary.js';
import { PosTime } from '../../app/ui/PosTime.js';

/*
 * Compile diagnostics (T17-017 thin, S06 `getCompilationResult`): each diagnostic shows its code,
 * message, location (a JSON Pointer into the procedure) and the suggested fix. Zero errors is said
 * in words. The notice that compilation checks structure, not business correctness comes from the
 * server's `semanticBoundaryNotice`.
 */

const SEVERITY_LABELS: Readonly<Record<CompilerDiagnosticView['severity'], MessageId>> = {
  ERROR: 'pos.procedures.diagnostics.severity.error',
  WARNING: 'pos.procedures.diagnostics.severity.warning',
  INFO: 'pos.procedures.diagnostics.severity.info',
  HINT: 'pos.procedures.diagnostics.severity.hint',
};

function DiagnosticRow({ diagnostic }: { diagnostic: CompilerDiagnosticView }): React.JSX.Element {
  return (
    <tr data-severity={diagnostic.severity}>
      <td>
        <Msg id={SEVERITY_LABELS[diagnostic.severity]} />
      </td>
      <td>
        <code className="pos-code">{diagnostic.code}</code>
      </td>
      <td>{diagnostic.message}</td>
      <td>
        <code className="pos-code">{diagnostic.pointer === '' ? '/' : diagnostic.pointer}</code>
      </td>
      <td>{diagnostic.fixHint ?? <Msg id="pos.procedures.diagnostics.noFix" />}</td>
    </tr>
  );
}

export function DiagnosticsPanel({
  compilationId,
}: {
  compilationId: PrefixedId<'cmp'>;
}): React.JSX.Element {
  const headingId = useId();
  const result = usePosQuery('getCompilationResult', { compilationId, include: ['diagnostics'] });
  return (
    <section className="pos-section" aria-labelledby={headingId} data-testid="diagnostics">
      <h3 id={headingId} className="pos-section__title">
        <Msg id="pos.procedures.diagnostics.title" />
      </h3>
      <DataBoundary query={result} target="resource" headingLevel={4}>
        {(ok) => {
          const view = ok.result;
          const diagnostics = view.diagnostics ?? [];
          return (
            <>
              <p role="status" data-testid="diagnostics-summary">
                <Msg
                  id="pos.procedures.diagnostics.summary"
                  values={{
                    errors: view.counts.error,
                    warnings: view.counts.warning,
                    compiler: view.compilerVersion,
                  }}
                />{' '}
                <PosTime instant={view.createdAt} />
              </p>
              {view.counts.error === 0 ? (
                <p data-testid="diagnostics-clean">
                  <Msg id="pos.procedures.diagnostics.clean" />
                </p>
              ) : null}
              {diagnostics.length === 0 ? (
                <EmptyState
                  headingLevel={4}
                  title={<Msg id="pos.procedures.diagnostics.empty.title" />}
                  description={<Msg id="pos.procedures.diagnostics.empty" />}
                />
              ) : (
                <table className="pos-table">
                  <thead>
                    <tr>
                      <th scope="col">
                        <Msg id="pos.procedures.diagnostics.col.severity" />
                      </th>
                      <th scope="col">
                        <Msg id="pos.procedures.diagnostics.col.code" />
                      </th>
                      <th scope="col">
                        <Msg id="pos.procedures.diagnostics.col.message" />
                      </th>
                      <th scope="col">
                        <Msg id="pos.procedures.diagnostics.col.location" />
                      </th>
                      <th scope="col">
                        <Msg id="pos.procedures.diagnostics.col.fix" />
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {diagnostics.map((diagnostic, index) => (
                      <DiagnosticRow
                        key={`${diagnostic.code}:${diagnostic.pointer}:${String(index)}`}
                        diagnostic={diagnostic}
                      />
                    ))}
                  </tbody>
                </table>
              )}
              {view.diagnosticsTruncated ? (
                <p className="pos-field__hint">
                  <Msg
                    id="pos.procedures.diagnostics.truncated"
                    values={{ total: view.diagnosticsTotal }}
                  />
                </p>
              ) : null}
              <p className="pos-field__hint">
                <Msg id="pos.compiler.semanticBoundary" />
              </p>
            </>
          );
        }}
      </DataBoundary>
    </section>
  );
}
