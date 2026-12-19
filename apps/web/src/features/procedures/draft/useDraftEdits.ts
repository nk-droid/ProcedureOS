import { useRef, useState } from 'react';
import type { PrefixedId, ProcedureDraftView } from '@procedureos/contracts';
import { useCommand } from '../../../app/state/useCommand.js';
import type { CommandController } from '../../../app/state/useCommand.js';
import type { Json } from './model.js';

/*
 * What the author changed since the draft was read, and how it is saved. Edits belong to the
 * revision they were made on, so a save over someone else's newer revision is refused by the
 * server and the author chooses (S09-AC-004). After a save the edits stay on screen until the
 * draft is read again at the new revision.
 */

type Edits = {
  readonly revision: number;
  /** One of the two, by the view the author typed in. */
  readonly document?: Json;
  readonly text?: string;
  readonly saved: boolean;
};

export type CheckedDraft = {
  readonly compilationId: PrefixedId<'cmp'>;
  readonly revision: number;
  readonly errors: number;
};

export type DraftEdits = {
  /** What the views show; `undefined` while the draft is read again after a save. */
  readonly document: Json | undefined;
  readonly text: string | undefined;
  readonly revision: number;
  readonly dirty: boolean;
  readonly busy: boolean;
  readonly checked: CheckedDraft | undefined;
  readonly save: CommandController<'saveProcedureDraft'>;
  readonly validate: CommandController<'validateProcedure'>;
  readonly setDocument: (document: Json) => void;
  readonly setText: (text: string) => void;
  readonly discard: () => void;
  /** Saves what changed, if anything, then runs `then`; nothing runs after a refused save. */
  readonly saveThen: (then: () => void) => void;
  /** Saves what changed and compiles the draft. */
  readonly check: () => void;
  /** Saves over the revision someone else saved in the meantime. */
  readonly saveOver: (latest: number) => void;
};

export function useDraftEdits(draft: ProcedureDraftView): DraftEdits {
  const [edits, setEdits] = useState<Edits | undefined>(undefined);
  const [checked, setChecked] = useState<CheckedDraft | undefined>(undefined);
  const after = useRef<((revision: number) => void) | undefined>(undefined);

  const pending = edits?.saved === true && draft.revision >= edits.revision ? undefined : edits;
  const dirty = pending !== undefined && !pending.saved;
  const revision = pending?.revision ?? draft.revision;

  const validate = useCommand('validateProcedure', {
    onSuccess: (ok) => {
      if (ok === undefined) return;
      const { compilationId, draftRevision, counts } = ok.result;
      setChecked({ compilationId, revision: draftRevision ?? revision, errors: counts.error });
    },
  });
  const save = useCommand('saveProcedureDraft', {
    onSuccess: (ok) => {
      const next = after.current;
      after.current = undefined;
      if (ok === undefined) return;
      const saved = ok.result.revision;
      setEdits((current) =>
        current === undefined ? undefined : { ...current, revision: saved, saved: true },
      );
      next?.(saved);
    },
    onFailure: () => {
      after.current = undefined;
    },
  });

  const send = (over: number, then: (revision: number) => void): void => {
    if (pending === undefined) return;
    after.current = then;
    save.submit({
      payload: {
        draftId: draft.id,
        saveKind: 'EXPLICIT',
        ...(pending.text === undefined
          ? { document: { ...pending.document } }
          : { yamlText: pending.text }),
      },
      expected: [{ aggregate: 'procedure_draft', id: draft.id, revision: over }],
    });
  };
  const compile = (at: number): void => {
    validate.submit({ payload: { draftId: draft.id, expectedDraftRevision: at } });
  };
  const change = (next: Pick<Edits, 'document' | 'text'>): void => {
    save.reset();
    setEdits({ ...next, revision, saved: false });
  };

  return {
    document: pending === undefined ? draft.document : pending.document,
    text: pending === undefined ? (draft.yamlText ?? undefined) : pending.text,
    revision,
    dirty,
    busy: save.submitting || validate.submitting,
    checked,
    save,
    validate,
    setDocument(document) {
      change({ document });
    },
    setText(text) {
      change({ text });
    },
    discard() {
      save.reset();
      setEdits(undefined);
    },
    saveThen(then) {
      if (dirty) send(revision, then);
      else then();
    },
    check() {
      if (dirty) send(revision, compile);
      else compile(revision);
    },
    saveOver(latest) {
      send(latest, compile);
    },
  };
}
