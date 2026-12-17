import { useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { buildDeepLink } from '@procedureos/contracts';
import type { PrefixedId, ValidateProcedureResult } from '@procedureos/contracts';
import { usePosClient } from '../../app/bridge/PosClientProvider.js';
import { Msg, useT } from '../../app/i18n/Msg.js';
import { useRouter } from '../../app/routing/Router.js';
import { CommandFeedback } from '../../app/state/OutcomeUnknown.js';
import { useCommand } from '../../app/state/useCommand.js';
import { Field } from '../../app/ui/Field.js';
import { DiagnosticsPanel } from './DiagnosticsPanel.js';

/*
 * Create a procedure from pasted PDL text (beat 3, S09 `createProcedure`, `createProcedureDraft`,
 * S06 `validateProcedure`, S09 `submitProcedureForReview`). There is no designer in this cut, so
 * the author pastes the text. "Check draft" creates the procedure once and a new draft each time,
 * compiles it and shows the diagnostics; when the key already names a procedure (a new version, or
 * the page was reloaded), the draft is added to that procedure instead of creating it again; a draft with no errors can be submitted for review, which
 * opens the procedure where it is reviewed and published. Whether the caller may author, and
 * whether the text parses, is the server's: the form shows what it answers and keeps the input.
 */

/** The `key:` line of the pasted text, to save typing it twice. */
export function keyOf(text: string): string {
  return /^key:\s*['"]?([A-Za-z0-9._-]+)['"]?\s*$/m.exec(text)?.[1] ?? '';
}

type Draft = {
  readonly procedureId: PrefixedId<'prc'>;
  readonly draftId: PrefixedId<'drf'>;
  readonly revision: number;
};

function SubmitDraft({ draft }: { draft: Draft }): React.JSX.Element {
  const t = useT();
  const { navigate } = useRouter();
  const [semver, setSemver] = useState('1.0.0');
  const [notes, setNotes] = useState('');
  const submit = useCommand('submitProcedureForReview', {
    onSuccess: () => {
      navigate(buildDeepLink('procedure', { procedureId: draft.procedureId }));
    },
  });
  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (notes.trim() === '' || semver.trim() === '' || submit.submitting) return;
    submit.submit({
      payload: {
        draftId: draft.draftId,
        semver: semver.trim(),
        releaseNotes: notes,
        effectivity: { effectiveFrom: { mode: 'AT_PUBLICATION' } },
        applicability: { kind: 'ALL_SCOPES' },
      },
      expected: [{ aggregate: 'procedure_draft', id: draft.draftId, revision: draft.revision }],
    });
  };
  return (
    <form
      className="pos-form"
      noValidate
      onSubmit={onSubmit}
      aria-label={t('pos.procedures.draft.submit.form')}
      data-testid="draft-submit-form"
    >
      <p role="status">
        <Msg id="pos.procedures.draft.ready" />
      </p>
      <Field label="pos.procedures.submit.semver">
        {(ids) => (
          <input
            {...ids}
            className="pos-input"
            name="semver"
            value={semver}
            onChange={(event) => {
              setSemver(event.target.value);
            }}
          />
        )}
      </Field>
      <Field label="pos.procedures.submit.notes">
        {(ids) => (
          <textarea
            {...ids}
            className="pos-input"
            name="releaseNotes"
            rows={2}
            value={notes}
            onChange={(event) => {
              setNotes(event.target.value);
            }}
          />
        )}
      </Field>
      <CommandFeedback command={submit} headingLevel={5} />
      <div className="pos-form__actions">
        <button
          type="submit"
          className="pos-button pos-button--primary"
          aria-disabled={notes.trim() === '' || submit.submitting || undefined}
        >
          <Msg id="pos.procedures.submit.action" />
        </button>
      </div>
    </form>
  );
}

/** Pages read while looking for a procedure by key: 10 × 200, far more than a tenant has in R1. */
const LOOKUP_PAGES = 10;

export function DraftWorkbench(): React.JSX.Element {
  const t = useT();
  const client = usePosClient();
  const headingId = useId();
  const [key, setKey] = useState('');
  const [name, setName] = useState('');
  const [text, setText] = useState('');
  const [procedure, setProcedure] = useState<
    { readonly id: PrefixedId<'prc'>; readonly key: string } | undefined
  >(undefined);
  const [draft, setDraft] = useState<Draft | undefined>(undefined);
  const [checked, setChecked] = useState<ValidateProcedureResult | undefined>(undefined);
  const [looking, setLooking] = useState(false);
  // What the chained commands send: the text as it was when "Check draft" was pressed.
  const sent = useRef<{ key: string; text: string; procedureId?: PrefixedId<'prc'> }>({
    key: '',
    text: '',
  });

  const validate = useCommand('validateProcedure', {
    onSuccess: (ok) => {
      if (ok !== undefined) setChecked(ok.result);
    },
  });
  const createDraft = useCommand('createProcedureDraft', {
    onSuccess: (ok) => {
      const procedureId = sent.current.procedureId;
      if (ok === undefined || procedureId === undefined) return;
      const made: Draft = {
        procedureId,
        draftId: ok.result.draftId,
        revision: ok.result.revision,
      };
      setDraft(made);
      validate.submit({
        payload: { draftId: made.draftId, expectedDraftRevision: made.revision },
      });
    },
  });
  const startDraft = (procedureId: PrefixedId<'prc'>): void => {
    createDraft.submit({
      payload: { procedureId, origin: 'MANUAL', yamlText: sent.current.text },
    });
  };
  const createProcedure = useCommand('createProcedure', {
    onSuccess: (ok) => {
      if (ok === undefined) return;
      sent.current.procedureId = ok.result.procedureId;
      setProcedure({ id: ok.result.procedureId, key: sent.current.key });
      startDraft(ok.result.procedureId);
    },
  });

  /** The procedure the key already names, if any. The list has no key filter, so it is paged. */
  const findProcedure = async (procedureKey: string): Promise<PrefixedId<'prc'> | undefined> => {
    let cursor: string | undefined;
    for (let pages = 0; pages < LOOKUP_PAGES; pages += 1) {
      const ok = await client.query(
        'listProcedures',
        {},
        { limit: 200, ...(cursor === undefined ? {} : { cursor }) },
      );
      const found = ok.result.items.find((item) => item.key === procedureKey);
      if (found !== undefined) return found.id;
      cursor = ok.result.nextCursor;
      if (cursor === undefined) return undefined;
    }
    return undefined;
  };

  const busy =
    looking || createProcedure.submitting || createDraft.submitting || validate.submitting;
  const ready = key.trim() !== '' && name.trim() !== '' && text.trim() !== '';
  const onCheck = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!ready || busy) return;
    setDraft(undefined);
    setChecked(undefined);
    sent.current = { key: key.trim(), text };
    const draftFor = (procedureId: PrefixedId<'prc'>): void => {
      sent.current.procedureId = procedureId;
      setProcedure({ id: procedureId, key: sent.current.key });
      startDraft(procedureId);
    };
    if (procedure?.key === sent.current.key) {
      draftFor(procedure.id);
      return;
    }
    // A failed lookup falls through to create, whose answer the form shows.
    setLooking(true);
    void findProcedure(sent.current.key)
      .catch(() => undefined)
      .then((found) => {
        setLooking(false);
        if (found === undefined) {
          createProcedure.submit({ payload: { key: sent.current.key, name: name.trim() } });
        } else {
          draftFor(found);
        }
      });
  };

  const errors = checked?.counts.error;
  return (
    <section className="pos-section" aria-labelledby={headingId} data-testid="draft-workbench">
      <h2 id={headingId} className="pos-section__title">
        <Msg id="pos.procedures.draft.title" />
      </h2>
      <p className="pos-field__hint">
        <Msg id="pos.procedures.draft.intro" />
      </p>
      <form
        className="pos-form"
        noValidate
        onSubmit={onCheck}
        aria-label={t('pos.procedures.draft.form')}
      >
        <Field label="pos.procedures.draft.key" hint="pos.procedures.draft.keyHint">
          {(ids) => (
            <input
              {...ids}
              className="pos-input"
              name="procedureKey"
              autoComplete="off"
              value={key}
              onChange={(event) => {
                setKey(event.target.value);
              }}
            />
          )}
        </Field>
        <Field label="pos.procedures.draft.name">
          {(ids) => (
            <input
              {...ids}
              className="pos-input"
              name="procedureName"
              autoComplete="off"
              value={name}
              onChange={(event) => {
                setName(event.target.value);
              }}
            />
          )}
        </Field>
        <Field label="pos.procedures.draft.text">
          {(ids) => (
            <textarea
              {...ids}
              className="pos-input"
              name="procedureText"
              rows={10}
              spellCheck={false}
              value={text}
              onChange={(event) => {
                setText(event.target.value);
                if (key.trim() === '') setKey(keyOf(event.target.value));
              }}
            />
          )}
        </Field>
        <CommandFeedback command={createProcedure} headingLevel={3} />
        <CommandFeedback command={createDraft} headingLevel={3} />
        <CommandFeedback command={validate} headingLevel={3} />
        <div className="pos-form__actions">
          <button
            type="submit"
            className="pos-button pos-button--primary"
            aria-disabled={!ready || busy || undefined}
          >
            <Msg id={busy ? 'pos.procedures.check.checking' : 'pos.procedures.draft.check'} />
          </button>
        </div>
      </form>
      {checked === undefined ? null : (
        <DiagnosticsPanel key={checked.compilationId} compilationId={checked.compilationId} />
      )}
      {errors === undefined ? null : errors > 0 ? (
        <p role="status" data-testid="draft-has-errors">
          <Msg id="pos.procedures.draft.hasErrors" />
        </p>
      ) : draft === undefined ? null : (
        <SubmitDraft draft={draft} />
      )}
    </section>
  );
}
