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
 * or warning as a card with the suggested fix. Each one in full (code, message, location as a JSON
 * Pointer, fix) is under "Technical details". The notice that compilation checks structure, not
 * business correctness, comes from the server's `semanticBoundaryNotice` and is said once.
 */

const SEVERITY_LABELS: Readonly<Record<CompilerDiagnosticView['severity'], MessageId>> = {
  ERROR: 'pos.procedures.diagnostics.severity.error',
  WARNING: 'pos.procedures.diagnostics.severity.warning',
  INFO: 'pos.procedures.diagnostics.severity.info',
  HINT: 'pos.procedures.diagnostics.severity.hint',
};

function DiagnosticEntry({
  diagnostic,
}: {
  diagnostic: CompilerDiagnosticView;
}): React.JSX.Element {
  return (
    <li className="pos-diag__entry" data-severity={diagnostic.severity}>
      <dl className="pos-dl">
        <dt>
          <Msg id="pos.procedures.diagnostics.col.severity" />
        </dt>
        <dd>
          <Msg id={SEVERITY_LABELS[diagnostic.severity]} />
        </dd>
        <dt>
          <Msg id="pos.procedures.diagnostics.col.code" />
        </dt>
        <dd>
          <code className="pos-code">{diagnostic.code}</code>
        </dd>
        <dt>
          <Msg id="pos.procedures.diagnostics.col.message" />
        </dt>
        <dd>{diagnostic.message}</dd>
        <dt>
          <Msg id="pos.procedures.diagnostics.col.location" />
        </dt>
        <dd>
          <code className="pos-code">{diagnostic.pointer === '' ? '/' : diagnostic.pointer}</code>
        </dd>
        {diagnostic.fixHint === null ? null : (
          <>
            <dt>
              <Msg id="pos.procedures.diagnostics.col.fix" />
            </dt>
            <dd>{diagnostic.fixHint}</dd>
          </>
        )}
      </dl>
    </li>
  );
}

function ProblemCard({
  diagnostic,
  onShow,
}: {
  diagnostic: CompilerDiagnosticView;
  onShow: ((pointer: string) => void) | undefined;
}): React.JSX.Element {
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
      {onShow === undefined || diagnostic.pointer === '' ? null : (
        <button
          type="button"
          className="pos-button pos-button--subtle pos-diag__show"
          onClick={() => {
            onShow(diagnostic.pointer);
          }}
        >
          <Msg id="pos.procedures.diagnostics.show" />
        </button>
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
    <ul className="pos-diag__entries">
      {diagnostics.map((diagnostic, index) => (
        <DiagnosticEntry
          key={`${diagnostic.code}:${diagnostic.pointer}:${String(index)}`}
          diagnostic={diagnostic}
        />
      ))}
    </ul>
  );
}

export function DiagnosticsPanel({
  compilationId,
  version,
  headingLevel = 3,
  card = false,
  onShow,
  children,
}: {
  compilationId: PrefixedId<'cmp'>;
  /** The version the compilation belongs to, said under the title. */
  version?: string;
  headingLevel?: 2 | 3;
  /** Rendered as a card of its own (the detail rail); otherwise it sits inside one. */
  card?: boolean;
  /** Offers to show each problem where it is in the draft (the draft editor). */
  onShow?: (pointer: string) => void;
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
                      onShow={onShow}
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
