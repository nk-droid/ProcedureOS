import { useEffect, useState } from 'react';
import { Field } from '../../app/ui/Field.js';
import { Msg, useT } from '../../app/i18n/Msg.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { useSampleState, useSampleStore } from '../../app/sample/useSample.js';
import './sample.css';

/** Stands in for the people until they are loaded; a raw persona key never shows. */
const LOADING_LABEL = '…';

/*
 * The bar over every screen while the sample workspace is on (judge path A2): what this is, who the
 * person is acting as, and the way back. The persona is a synthetic principal; the server enforces
 * what it may do, so the select only chooses which one to send.
 */
export function SampleBanner(): React.JSX.Element | null {
  const { mode, persona } = useSampleState();
  const store = useSampleStore();
  const t = useT();
  const workspace = usePosQuery('getSampleWorkspace', {}, { enabled: mode === 'sample' });
  const listed = workspace.data?.result.personas;
  // Switching person refetches everything; the list stays as it was until the new answer is there.
  const [personas, setPersonas] = useState(listed);
  if (listed !== undefined && listed !== personas) setPersonas(listed);

  // A saved persona the server does not list (for example after a reset) falls back to the first.
  const first = personas?.[0]?.key;
  const known = personas?.some((p) => p.key === persona) ?? true;
  useEffect(() => {
    if (!known && first !== undefined) store.setPersona(first);
  }, [known, first, store]);

  if (mode !== 'sample') return null;
  return (
    <section className="pos-sample-bar" aria-label={t('pos.sample.banner.region')}>
      <p className="pos-sample-bar__label">
        <Msg id="pos.sample.banner.label" />
      </p>
      <div className="pos-sample-bar__actions">
        <Field label="pos.sample.banner.actingAs">
          {(props) => (
            <select
              {...props}
              className="pos-input pos-sample-bar__select"
              value={persona}
              onChange={(event) => {
                store.setPersona(event.target.value as typeof persona);
              }}
            >
              {personas === undefined ? (
                <option value={persona}>{LOADING_LABEL}</option>
              ) : (
                personas.map((p) => (
                  <option key={p.key} value={p.key}>
                    {t('pos.sample.banner.persona', {
                      name: p.displayName,
                      roles: p.roles.join(', '),
                    })}
                  </option>
                ))
              )}
            </select>
          )}
        </Field>
        <button
          type="button"
          className="pos-button pos-button--subtle"
          onClick={() => {
            store.leave();
          }}
        >
          <Msg id="pos.sample.banner.back" />
        </button>
      </div>
    </section>
  );
}
