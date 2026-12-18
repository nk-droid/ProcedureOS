import { useState } from 'react';
import type { KeyboardEvent } from 'react';
import { useT } from '../../app/i18n/Msg.js';

/** A list value as tags: Enter or comma adds the typed entry, Backspace on empty removes the last. */
export function TagInput({
  label,
  tags,
  onChange,
}: {
  label: string;
  tags: readonly string[];
  onChange: (tags: readonly string[]) => void;
}): React.JSX.Element {
  const t = useT();
  const [draft, setDraft] = useState('');
  const commit = (): void => {
    const parts = draft
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part !== '' && !tags.includes(part));
    if (parts.length > 0) onChange([...tags, ...parts]);
    setDraft('');
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault();
      commit();
    } else if (event.key === 'Backspace' && draft === '' && tags.length > 0) {
      onChange(tags.slice(0, -1));
    }
  };
  return (
    <div className="pos-tags">
      {tags.map((tag) => (
        <span key={tag} className="pos-chip">
          {tag}
          <button
            type="button"
            className="pos-tags__remove"
            aria-label={t('pos.evidence.submit.removeTag', { tag })}
            onClick={() => {
              onChange(tags.filter((other) => other !== tag));
            }}
          >
            {String.fromCharCode(215)}
          </button>
        </span>
      ))}
      <input
        className="pos-tags__input"
        aria-label={label}
        value={draft}
        placeholder={t('pos.evidence.submit.tagPlaceholder')}
        onChange={(event) => {
          setDraft(event.target.value);
        }}
        onKeyDown={onKeyDown}
        onBlur={commit}
      />
    </div>
  );
}
