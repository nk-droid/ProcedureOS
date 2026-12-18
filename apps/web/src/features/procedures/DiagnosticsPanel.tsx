import { useId } from 'react';
import type { ReactNode } from 'react';
import type { CompilerDiagnosticView, PrefixedId } from '@procedureos/contracts';
import { EmptyState } from '@procedureos/ui-kit';
import { Msg } from '../../app/i18n/Msg.js';
import type { MessageId } from '../../app/i18n/messages.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { DataBoundary } from '../../app/state/DataBoundary.js';
import { TechnicalDetails } from '../../app/ui/Disclosure.js';
import { Lozenge } from '../../app/ui/Lozenge.js';
import { PosTime } from '../../app/ui/PosTime.js';
import './procedures.css';

/*
 * Compile diagnostics (T17-017 thin, S06 `getCompilationResult`): one status line, then each error
 * or warning as a card with the suggested fix. The full table (code, message, location as a JSON
 * Pointer, fix) is under "Technical details". The notice that compilation checks structure, not
 * business correctness, comes from the server's `semanticBoundaryNotice` and is said once.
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

function ProblemCard({ diagnostic }: { diagnostic: CompilerDiagnosticView }): React.JSX.Element {
  return (
    <li className="pos-diag__problem" data-human-severity={diagnostic.severity}>
      <p className="pos-diag__message">
        <Lozenge tone={diagnostic.severity === 'ERROR' ? 'refused' : 'turn'}>
          <Msg id={SEVERITY_LABELS[diagnostic.severity]} />
        </Lozenge>
        <span>{diagnostic.message}</span>
      </p>
      {diagnostic.fixHint === null ? null : (
        <p className="pos-diag__fix">
          <span className="pos-diag__fix-label">
            <Msg id="pos.procedures.diagnostics.col.fix" />
          </span>{' '}
          {diagnostic.fixHint}
        </p>
      )}
    </li>
  );
}

function TechnicalTable({
  diagnostics,
}: {
  diagnostics: readonly CompilerDiagnosticView[];
}): React.JSX.Element {
  return diagnostics.length === 0 ? (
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
  );
}

export function DiagnosticsPanel({
  compilationId,
  version,
  headingLevel = 3,
  card = false,
  children,
}: {
  compilationId: PrefixedId<'cmp'>;
  /** The version the compilation belongs to, said under the title. */
  version?: string;
  headingLevel?: 2 | 3;
  /** Rendered as a card of its own (the detail rail); otherwise it sits inside one. */
  card?: boolean;
  /** What to do about the result, said right under the status line. */
  children?: ReactNode;
}): React.JSX.Element {
  const headingId = useId();
  const Heading = headingLevel === 2 ? 'h2' : 'h3';
  const result = usePosQuery('getCompilationResult', { compilationId, include: ['diagnostics'] });
  return (
    <section
      className={card ? 'pos-pcard pos-diag' : 'pos-diag'}
      aria-labelledby={headingId}
      data-testid="diagnostics"
    >
      <div className="pos-pcard__head">
        <div>
          <Heading id={headingId} className="pos-pcard__title">
            <Msg id="pos.procedures.diagnostics.title" />
          </Heading>
          {version === undefined ? null : (
            <p className="pos-pcard__sub">
              <Msg id="pos.procedures.version" values={{ version }} />
            </p>
          )}
        </div>
      </div>
      <DataBoundary query={result} target="resource" headingLevel={headingLevel === 2 ? 3 : 4}>
        {(ok) => {
          const view = ok.result;
          const diagnostics = view.diagnostics ?? [];
          const problems = diagnostics.filter(
            (d) => d.severity === 'ERROR' || d.severity === 'WARNING',
          );
          const clean = view.counts.error === 0;
          return (
            <>
              <p className="pos-diag__status" role="status" data-testid="diagnostics-summary">
                <Lozenge tone={clean ? 'done' : 'refused'}>
                  <Msg
                    id={
                      clean
                        ? 'pos.procedures.diagnostics.compiles'
                        : 'pos.procedures.diagnostics.fails'
                    }
                  />
                </Lozenge>
                <span className="pos-diag__counts">
                  <Msg
                    id="pos.procedures.diagnostics.counts"
                    values={{ errors: view.counts.error, warnings: view.counts.warning }}
                  />
                </span>
                {clean ? <span data-testid="diagnostics-clean" /> : null}
              </p>
              {children}
              {problems.length === 0 ? null : (
                <ul className="pos-diag__problems" data-testid="diagnostics-problems">
                  {problems.map((diagnostic, index) => (
                    <ProblemCard
                      key={`${diagnostic.code}:${diagnostic.pointer}:${String(index)}`}
                      diagnostic={diagnostic}
                    />
                  ))}
                </ul>
              )}
              <div className="pos-diag__foot">
                <TechnicalDetails testId="diagnostics-technical">
                  <p className="pos-help">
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
                  <TechnicalTable diagnostics={diagnostics} />
                  {view.diagnosticsTruncated ? (
                    <p className="pos-field__hint">
                      <Msg
                        id="pos.procedures.diagnostics.truncated"
                        values={{ total: view.diagnosticsTotal }}
                      />
                    </p>
                  ) : null}
                </TechnicalDetails>
              </div>
              <p className="pos-pcard__note">
                <Msg id="pos.compiler.semanticBoundary" />
              </p>
            </>
          );
        }}
      </DataBoundary>
    </section>
  );
}
