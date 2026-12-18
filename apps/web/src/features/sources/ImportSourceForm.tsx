import { useId, useState } from 'react';
import type { FormEvent } from 'react';
import { buildDeepLink } from '@procedureos/contracts';
import type { ImportSourceResult } from '@procedureos/contracts';
import { Msg, useT } from '../../app/i18n/Msg.js';
import { Link } from '../../app/routing/Router.js';
import { CommandFeedback } from '../../app/state/OutcomeUnknown.js';
import { useCommand } from '../../app/state/useCommand.js';
import './sources.css';

/*
 * Imports one Confluence page by page ID or URL (T08-030 thin, S04 `importSource`). There is no
 * search picker: the user pastes what they have, and the server validates it. A page ID is digits
 * only; anything else is sent as a URL. The source is read with the caller's own access.
 */

const PAGE_ID = /^[0-9]{1,20}$/;

export function importSelector(
  text: string,
): { kind: 'CONFLUENCE_PAGE'; pageId: string } | { kind: 'CONFLUENCE_URL'; url: string } {
  const value = text.trim();
  return PAGE_ID.test(value)
    ? { kind: 'CONFLUENCE_PAGE', pageId: value }
    : { kind: 'CONFLUENCE_URL', url: value };
}

export function ImportSourceForm(): React.JSX.Element {
  const t = useT();
  const [text, setText] = useState('');
  const [imported, setImported] = useState<ImportSourceResult | null>(null);
  const headingId = useId();
  const fieldId = useId();
  const hintId = useId();
  const importer = useCommand('importSource', {
    onSuccess: (ok) => {
      if (ok !== undefined) setImported(ok.result);
      setText('');
    },
  });

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (text.trim() === '' || importer.submitting) return;
    setImported(null);
    importer.submit({ payload: { source: importSelector(text) } });
  };

  return (
    <section className="pos-scard pos-import" aria-labelledby={headingId}>
      <div>
        <h2 id={headingId} className="pos-scard__title">
          <Msg id="pos.sources.import.title" />
        </h2>
        <p className="pos-scard__sub" id={hintId}>
          <Msg id="pos.sources.import.hint" />
        </p>
      </div>
      <form
        className="pos-import__form"
        noValidate
        onSubmit={onSubmit}
        aria-label={t('pos.sources.import.title')}
      >
        <label className="pos-import__label" htmlFor={fieldId}>
          <Msg id="pos.sources.import.field" />
        </label>
        <div className="pos-import__row">
          <input
            id={fieldId}
            aria-describedby={hintId}
            className="pos-input"
            type="text"
            name="source"
            autoComplete="off"
            spellCheck={false}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              if (importer.phase !== 'IDLE' && importer.phase !== 'SUBMITTING') importer.reset();
            }}
          />
          <button
            type="submit"
            className="pos-button pos-button--primary"
            aria-disabled={text.trim() === '' || importer.submitting || undefined}
          >
            <Msg
              id={
                importer.submitting ? 'pos.sources.import.importing' : 'pos.sources.import.submit'
              }
            />
          </button>
        </div>
        <CommandFeedback command={importer} headingLevel={3} />
        <p role="status" className="pos-import__status">
          {imported === null ? null : (
            <>
              <Msg
                id={
                  imported.alreadyImported
                    ? 'pos.sources.import.already'
                    : 'pos.sources.import.done'
                }
                values={{ version: imported.sourceVersion, clauses: imported.clauseCount }}
              />{' '}
              <Link to={buildDeepLink('source', { sourceId: imported.sourceId })}>
                <Msg id="pos.sources.import.open" />
              </Link>
            </>
          )}
        </p>
      </form>
    </section>
  );
}
