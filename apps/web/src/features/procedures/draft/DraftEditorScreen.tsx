import { useEffect, useId, useRef, useState } from 'react';
import { buildDeepLink } from '@procedureos/contracts';
import type { PrefixedId, ProcedureDraftView } from '@procedureos/contracts';
import { LoadingState, NotAvailableState } from '@procedureos/ui-kit';
import { Msg, useT } from '../../../app/i18n/Msg.js';
import type { MessageId } from '../../../app/i18n/messages.js';
import { usePosQuery } from '../../../app/query/usePosQuery.js';
import { Link } from '../../../app/routing/Router.js';
import { PageHeader } from '../../../app/routing/screens.js';
import type { ScreenProps } from '../../../app/routing/screens.js';
import { DataBoundary } from '../../../app/state/DataBoundary.js';
import { CommandFeedback } from '../../../app/state/OutcomeUnknown.js';
import { Lozenge } from '../../../app/ui/Lozenge.js';
import { PersonChip } from '../../../app/ui/Person.js';
import { PosTime } from '../../../app/ui/PosTime.js';
import { ReviewItems } from '../../drafting/ReviewItems.js';
import { DiagnosticsPanel } from '../DiagnosticsPanel.js';
import { SubmitDraft } from '../SubmitDraft.js';
import { DraftSteps, pathKey } from './DraftSteps.js';
import { ORIGIN_COPY } from './origin.js';
import { brokenLine, modelOf, placeOf, rangeOf, rangeOfLine, attentionCounts } from './model.js';
import { useDraftEdits } from './useDraftEdits.js';
import type { DraftEdits } from './useDraftEdits.js';
import '../procedures.css';

/*
 * The draft editor: a person corrects a draft in the app, whoever wrote it (the AI drafter, a
 * plain skeleton or an author who pasted text). Two views of the same draft, its steps as a form
 * and its full PDL text; beside them the compile check, with a way to each problem, and what the
 * drafter left for a person. A draft that compiles is submitted for review from here. Whether the
 * caller may edit, and whether the draft is right, is the server's and the reviewer's.
 */

const REASON_COPY: Readonly<Record<string, MessageId>> = {
  YAML_INVALID: 'pos.procedures.edit.reason.yamlInvalid',
  KEY_MISMATCH: 'pos.procedures.edit.reason.keyMismatch',
  TOO_MANY_NODES: 'pos.procedures.edit.reason.tooLarge',
  DOCUMENT_TOO_LARGE: 'pos.procedures.edit.reason.tooLarge',
  DRAFT_LOCKED: 'pos.procedures.edit.locked',
  DRAFT_CLOSED: 'pos.procedures.edit.closed',
};

type View = 'steps' | 'text';
const VIEWS: readonly (readonly [View, MessageId])[] = [
  ['steps', 'pos.procedures.edit.view.steps'],
  ['text', 'pos.procedures.edit.view.text'],
];

type Range = { readonly start: number; readonly end: number };
/** The text area's `line-height` in pixels, to bring a line into view. */
const LINE_PX = 19;
const LINES_ABOVE = 4;

function selectRange(area: HTMLTextAreaElement, { start, end }: Range): void {
  area.focus();
  area.setSelectionRange(start, end);
  const line = area.value.slice(0, start).split('\n').length - 1;
  area.scrollTop = Math.max(0, line - LINES_ABOVE) * LINE_PX;
  area.scrollLeft = 0;
}

/** Opens the row of the innermost element on the way to `pointer`; `false` when none has one. */
function openRow(root: HTMLElement | null, pointer: string): boolean {
  const segments = pointer.split('/').slice(1);
  for (let length = segments.length; length > 0; length -= 1) {
    const key = pathKey(segments.slice(0, length));
    const target = root?.querySelector<HTMLElement>(`[data-path="${CSS.escape(key)}"]`);
    if (target === null || target === undefined) continue;
    const row = target.closest('details');
    if (row !== null) row.open = true;
    (target === row ? (row.querySelector('summary') ?? target) : target).focus();
    target.scrollIntoView({ block: 'center' });
    return true;
  }
  return false;
}

/** The result of the last check, and the form that submits a draft that passed it. */
function CheckRail({
  draft,
  edits,
  needed,
  onShow,
}: {
  draft: ProcedureDraftView;
  edits: DraftEdits;
  /** Rows a person must still complete; they compile, so only the author is told. */
  needed: number;
  onShow: (pointer: string) => void;
}): React.JSX.Element {
  const headingId = useId();
  const { checked } = edits;
  if (checked === undefined) {
    return (
      <section className="pos-pcard" aria-labelledby={headingId} data-testid="draft-unchecked">
        <h2 id={headingId} className="pos-pcard__title">
          <Msg id="pos.procedures.edit.unchecked.title" />
        </h2>
        <p className="pos-pcard__sub">
          <Msg id="pos.procedures.edit.unchecked" />
        </p>
      </section>
    );
  }
  const current = !edits.dirty && checked.revision === edits.revision;
  const release = draft.document['releaseVersion'];
  return (
    <>
      <DiagnosticsPanel
        key={checked.compilationId}
        compilationId={checked.compilationId}
        headingLevel={2}
        card
        onShow={onShow}
      >
        {current ? null : (
          <p role="status" className="pos-workbench__fix" data-testid="draft-check-old">
            <Msg id="pos.procedures.edit.checkOld" />
          </p>
        )}
      </DiagnosticsPanel>
      {current && checked.errors === 0 ? (
        <div>
          {needed === 0 ? null : (
            <p role="status" className="pos-draft__note" data-testid="draft-unfinished">
              <Msg id="pos.procedures.edit.unfinished" values={{ needed }} />
            </p>
          )}
          <SubmitDraft
            draft={{
              procedureId: draft.procedureId,
              draftId: draft.id,
              revision: checked.revision,
            }}
            {...(typeof release === 'string' ? { version: release } : {})}
          />
        </div>
      ) : null}
    </>
  );
}

/** What the drafting run left for a person, with what is already settled marked as done. */
function DrafterNotes({
  runId,
  document,
  onShow,
}: {
  runId: PrefixedId<'exr'>;
  document: DraftEdits['document'];
  onShow: (pointer: string) => void;
}): React.JSX.Element | null {
  const run = usePosQuery('getDraftingRun', { runId });
  const result = run.data?.result;
  if (result === undefined || result.reviewItems.length === 0) return null;
  const model = modelOf(document ?? {});
  return (
    <div className="pos-pcard">
      <ReviewItems
        run={result}
        placeOf={(item) => {
          const place = placeOf(model, item);
          if (place === undefined) return undefined;
          return {
            done: place.done,
            onShow: () => {
              onShow(`/${pathKey(place.path)}`);
            },
          };
        }}
      />
    </div>
  );
}

/** Someone else saved the draft after this page read it: the author picks whose text stays. */
function Conflict({
  onTheirs,
  onMine,
  busy,
}: {
  onTheirs: () => void;
  onMine: () => void;
  busy: boolean;
}): React.JSX.Element {
  return (
    <div role="alert" className="pos-dedit__conflict" data-testid="draft-conflict">
      <p>
        <Msg id="pos.procedures.edit.conflict" />
      </p>
      <div className="pos-workbench__actions">
        <button
          type="button"
          className="pos-button"
          aria-disabled={busy || undefined}
          onClick={onTheirs}
        >
          <Msg id="pos.procedures.edit.conflict.theirs" />
        </button>
        <button
          type="button"
          className="pos-button"
          aria-disabled={busy || undefined}
          onClick={onMine}
        >
          <Msg id="pos.procedures.edit.conflict.mine" />
        </button>
      </div>
    </div>
  );
}

function runIdOf(draft: ProcedureDraftView): PrefixedId<'exr'> | undefined {
  const mark = draft.document['x-pos-extraction'];
  const runId = (mark as { runId?: unknown } | null | undefined)?.runId;
  return typeof runId === 'string' && runId.startsWith('exr_')
    ? (runId as PrefixedId<'exr'>)
    : undefined;
}

function Editor({
  draft,
  reread,
}: {
  draft: ProcedureDraftView;
  /** Reads the draft again and answers with its revision. */
  reread: () => Promise<number | undefined>;
}): React.JSX.Element {
  const t = useT();
  const headingId = useId();
  const edits = useDraftEdits(draft);
  const [view, setView] = useState<View>('steps');
  const [rereading, setRereading] = useState(false);
  const steps = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  // A place to show once the text view is on screen.
  const target = useRef<((text: string) => Range | undefined) | undefined>(undefined);

  const { save, validate, dirty, text, document } = edits;
  const editable = draft.status === 'OPEN';
  const readOnly = !editable || edits.busy || rereading;

  useEffect(() => {
    if (view !== 'text' || area.current === null || target.current === undefined) return;
    const range = target.current(area.current.value);
    target.current = undefined;
    if (range !== undefined) selectRange(area.current, range);
  });

  const onView = (next: View): void => {
    if (next === view || edits.busy) return;
    edits.saveThen(() => {
      setView(next);
    });
  };
  const onShow = (pointer: string): void => {
    if (view === 'steps' && openRow(steps.current, pointer)) return;
    const place = (shown: string) => rangeOf(shown, draft.document, pointer);
    if (view === 'text' && area.current !== null) {
      const range = place(area.current.value);
      if (range !== undefined) selectRange(area.current, range);
      return;
    }
    target.current = place;
    onView('text');
  };

  const line = brokenLine(save.error?.fieldErrors ?? []);
  const stale = save.error?.code === 'CONFLICT_STALE_REVISION';
  const afterReread = (then: (revision: number) => void): void => {
    setRereading(true);
    void reread().then((revision) => {
      setRereading(false);
      if (revision !== undefined) then(revision);
    });
  };
  const counts = document === undefined ? undefined : attentionCounts(modelOf(document));
  const dropsComments = view === 'steps' && dirty && /^\s*#/m.test(draft.yamlText ?? '');
  const runId = runIdOf(draft);

  return (
    <div className="pos-columns">
      <section className="pos-pcard" aria-labelledby={headingId} data-testid="draft-editor">
        <div className="pos-pcard__head">
          <div>
            <h2 id={headingId} className="pos-pcard__title">
              <Msg id="pos.procedures.edit.title" />
            </h2>
            <p className="pos-pcard__sub" role="status" data-testid="draft-left">
              {counts === undefined || counts.open === 0 ? (
                <Msg id="pos.procedures.edit.intro" />
              ) : (
                <Msg id="pos.procedures.edit.left" values={counts} />
              )}
            </p>
          </div>
          <div
            className="pos-dedit__views"
            role="group"
            aria-label={t('pos.procedures.edit.views')}
          >
            {VIEWS.map(([id, label]) => (
              <button
                key={id}
                type="button"
                className="pos-dedit__view"
                aria-pressed={view === id}
                aria-disabled={edits.busy || undefined}
                onClick={() => {
                  onView(id);
                }}
              >
                <Msg id={label} />
              </button>
            ))}
          </div>
        </div>
        {editable ? null : (
          <p className="pos-draft__note" role="status" data-testid="draft-read-only">
            <Msg
              id={
                draft.status === 'LOCKED_IN_REVIEW'
                  ? 'pos.procedures.edit.locked'
                  : 'pos.procedures.edit.closed'
              }
            />
          </p>
        )}
        {editable ? (
          <div className="pos-workbench__actions pos-dedit__actions">
            <button
              type="button"
              className="pos-button pos-button--primary"
              aria-disabled={edits.busy || rereading || undefined}
              onClick={() => {
                if (!edits.busy && !rereading) edits.check();
              }}
            >
              <Msg
                id={
                  edits.busy
                    ? 'pos.procedures.check.checking'
                    : dirty
                      ? 'pos.procedures.edit.saveAndCheck'
                      : 'pos.procedures.draft.check'
                }
              />
            </button>
            {dirty ? (
              <button
                type="button"
                className="pos-button pos-button--subtle"
                aria-disabled={edits.busy || undefined}
                onClick={() => {
                  if (!edits.busy) edits.discard();
                }}
              >
                <Msg id="pos.procedures.edit.discard" />
              </button>
            ) : null}
            <span role="status" className="pos-dedit__saved" data-testid="draft-save-state">
              {dirty ? (
                <Msg
                  id={
                    dropsComments
                      ? 'pos.procedures.edit.unsavedComments'
                      : 'pos.procedures.edit.unsaved'
                  }
                />
              ) : (
                <>
                  <Msg id="pos.procedures.edit.saved" /> <PosTime instant={draft.updatedAt} />
                </>
              )}
            </span>
          </div>
        ) : null}
        {stale ? (
          <Conflict
            busy={edits.busy || rereading}
            onTheirs={() => {
              afterReread(edits.discard);
            }}
            onMine={() => {
              afterReread(edits.saveOver);
            }}
          />
        ) : (
          <CommandFeedback
            command={save}
            headingLevel={3}
            reasonText={(reason) => REASON_COPY[reason]}
            {...(line === undefined || view !== 'text'
              ? {}
              : {
                  actions: (
                    <button
                      type="button"
                      className="pos-button"
                      onClick={() => {
                        if (area.current !== null) {
                          selectRange(area.current, rangeOfLine(area.current.value, line));
                        }
                      }}
                    >
                      <Msg id="pos.procedures.edit.goToLine" values={{ line }} />
                    </button>
                  ),
                })}
          />
        )}
        <CommandFeedback command={validate} headingLevel={3} />
        {view === 'steps' ? (
          document === undefined ? (
            <LoadingState />
          ) : (
            <div ref={steps}>
              <DraftSteps document={document} readOnly={readOnly} onChange={edits.setDocument} />
            </div>
          )
        ) : text === undefined ? (
          draft.yamlText === null && !dirty ? (
            <p className="pos-help">
              <Msg id="pos.procedures.edit.noText" />
            </p>
          ) : (
            <LoadingState />
          )
        ) : (
          <textarea
            ref={area}
            className="pos-input pos-workbench__mono pos-workbench__text pos-dedit__text"
            name="draftText"
            aria-label={t('pos.procedures.draft.text')}
            rows={28}
            wrap="off"
            spellCheck={false}
            readOnly={readOnly}
            value={text}
            onChange={(event) => {
              edits.setText(event.target.value);
            }}
          />
        )}
      </section>
      <aside className="pos-rail" aria-label={t('pos.procedures.edit.rail')}>
        <CheckRail draft={draft} edits={edits} needed={counts?.needed ?? 0} onShow={onShow} />
        {runId === undefined ? null : (
          <DrafterNotes runId={runId} document={document} onShow={onShow} />
        )}
      </aside>
    </div>
  );
}

function DraftEditor({
  procedureId,
  draftId,
}: {
  procedureId: PrefixedId<'prc'>;
  draftId: PrefixedId<'drf'>;
}): React.JSX.Element {
  const t = useT();
  const procedure = usePosQuery('getProcedure', { procedureId });
  const query = usePosQuery('getProcedureDraft', { draftId });
  const draft = query.data?.result;
  const editor = draft === undefined ? undefined : lastEditor(draft);
  return (
    <>
      <header className="pos-pagehead" data-testid="draft-header">
        <div className="pos-pagehead__main">
          <nav className="pos-crumbs" aria-label={t('pos.procedures.crumbs')}>
            <Link to={buildDeepLink('procedures', {})}>
              <Msg id="pos.route.procedures.title" />
            </Link>
            <Link to={buildDeepLink('procedure', { procedureId })}>
              {procedure.data?.result.name ?? <Msg id="pos.route.procedure.title" />}
            </Link>
          </nav>
          <div className="pos-pagehead__title">
            <h1 className="pos-page-title" tabIndex={-1}>
              <Msg id="pos.route.procedureDraft.title" />
            </h1>
            {draft === undefined ? null : (
              <Lozenge tone="neutral">
                <Msg id={ORIGIN_COPY[draft.origin]} />
              </Lozenge>
            )}
          </div>
          {editor === undefined ? null : (
            <ul className="pos-prochead__facts">
              <li>
                <PersonChip
                  accountId={editor}
                  detail={<Msg id="pos.procedures.edit.lastEditor" />}
                />
              </li>
            </ul>
          )}
        </div>
      </header>
      <DataBoundary query={query} target="resource" headingLevel={2}>
        {(ok) => (
          <Editor
            key={ok.result.id}
            draft={ok.result}
            reread={async () => (await query.refetch()).data?.result.revision}
          />
        )}
      </DataBoundary>
    </>
  );
}

function lastEditor(draft: ProcedureDraftView): string | undefined {
  return [...draft.contributors].sort((a, b) => (a.lastAt < b.lastAt ? 1 : -1))[0]?.accountId;
}

export function DraftEditorScreen({ link, title }: ScreenProps): React.JSX.Element {
  return link.route === 'procedureDraft' ? (
    <DraftEditor
      key={link.params.draftId}
      procedureId={link.params.procedureId}
      draftId={link.params.draftId}
    />
  ) : (
    <>
      <PageHeader title={title} />
      <NotAvailableState headingLevel={2} />
    </>
  );
}
