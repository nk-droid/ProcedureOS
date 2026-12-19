import { useId } from 'react';
import type { ReactNode } from 'react';
import { Msg, useT } from '../../../app/i18n/Msg.js';
import type { MessageId } from '../../../app/i18n/messages.js';
import { Field } from '../../../app/ui/Field.js';
import { Lozenge } from '../../../app/ui/Lozenge.js';
import { NOBODY, accept, assign, attentionOf, bindingOf, edit, modelOf } from './model.js';
import type {
  DraftBranch,
  DraftModel,
  DraftRole,
  DraftRule,
  DraftStep,
  ElementPath,
  Json,
  Placeholder,
  Suggestion,
} from './model.js';

/*
 * The draft as a list of steps, people and rules to read and correct without the PDL text. Each
 * row opens to its fields. What the AI proposed says so until a person edits it or keeps it, and
 * what it could not fill in says what is missing. The order of steps is changed in the text.
 */

const TYPE_COPY: Readonly<Record<string, MessageId>> = {
  start: 'pos.procedures.edit.type.start',
  end: 'pos.procedures.edit.type.end',
  human_task: 'pos.procedures.edit.type.task',
  approval: 'pos.procedures.edit.type.approval',
  evidence_collection: 'pos.procedures.edit.type.evidence',
  decision: 'pos.procedures.edit.type.decision',
};

const MISSING_COPY: Readonly<Record<Placeholder, MessageId>> = {
  ROLE_MAPPING: 'pos.procedures.edit.missing.role',
  CONDITION: 'pos.procedures.edit.missing.condition',
  STEP: 'pos.procedures.edit.missing.step',
  EVIDENCE_CONTRACT: 'pos.procedures.edit.missing.evidence',
};

type Change = (next: Json) => void;

/** What the rows share: the document to change, and whether it may be changed now. */
type Editing = { readonly document: Json; readonly readOnly: boolean; readonly onChange: Change };

export const pathKey = (path: ElementPath): string => path.join('/');

function AttentionTag({ of }: { of: ReturnType<typeof attentionOf> }): React.JSX.Element | null {
  if (of === null) return null;
  return of === 'open' ? (
    <Lozenge tone="waiting">
      <Msg id="pos.procedures.edit.suggested" />
    </Lozenge>
  ) : (
    <Lozenge tone="turn">
      <Msg id="pos.procedures.edit.needsYou" />
    </Lozenge>
  );
}

function Row({
  of,
  title,
  kind,
  children,
}: {
  of: DraftRole | DraftStep | DraftRule;
  title: string;
  kind?: ReactNode;
  children: ReactNode;
}): React.JSX.Element {
  const { path, clauses } = of;
  return (
    <li>
      <details className="pos-dedit__row" data-path={pathKey(path)}>
        <summary>
          <span className="pos-dedit__what">
            <span className="pos-dedit__name">{title}</span>{' '}
            {kind === undefined ? null : <span className="pos-dedit__kind">{kind}</span>}
          </span>
          <span className="pos-dedit__marks">
            {clauses.length === 0 ? null : (
              <span className="pos-dedit__clauses">{clauses.join(', ')}</span>
            )}
            <AttentionTag of={attentionOf(of)} />
          </span>
        </summary>
        <div className="pos-dedit__fields">{children}</div>
      </details>
    </li>
  );
}

/** What is missing and, for a suggestion that is complete, the button that keeps it as it is. */
function Settle({
  path,
  suggestion,
  editing,
}: {
  path: ElementPath;
  suggestion: Suggestion | undefined;
  editing: Editing;
}): React.JSX.Element | null {
  if (suggestion === undefined) return null;
  const { placeholder, conditionText } = suggestion;
  // A placeholder without its value would not run; only a task without a contract can stay.
  const keepable = placeholder === undefined || placeholder === 'EVIDENCE_CONTRACT';
  return (
    <div className="pos-dedit__settle">
      {placeholder === undefined ? null : (
        <p className="pos-dedit__missing">
          <Msg id={MISSING_COPY[placeholder]} />
        </p>
      )}
      {conditionText === undefined ? null : (
        <p className="pos-dedit__source">
          <span className="pos-dedit__sourceLabel">
            <Msg id="pos.procedures.edit.sourceSays" />
          </span>{' '}
          {conditionText}
        </p>
      )}
      {keepable && !editing.readOnly ? (
        <button
          type="button"
          className="pos-button"
          onClick={() => {
            editing.onChange(accept(editing.document, path));
          }}
        >
          <Msg id="pos.procedures.edit.keep" />
        </button>
      ) : null}
    </div>
  );
}

function TextField({
  label,
  hint,
  value,
  path,
  field,
  editing,
  toValue = (text) => text,
  lines = 1,
  mono = false,
}: {
  label: MessageId;
  hint?: MessageId;
  value: string;
  path: ElementPath;
  field: string;
  editing: Editing;
  toValue?: (text: string) => string;
  lines?: number;
  mono?: boolean;
}): React.JSX.Element {
  const onText = (text: string): void => {
    editing.onChange(edit(editing.document, path, [field], toValue(text)));
  };
  return (
    <Field label={label} {...(hint === undefined ? {} : { hint })}>
      {(ids) => {
        const shared = {
          ...ids,
          className: mono ? 'pos-input pos-workbench__mono' : 'pos-input',
          name: `${pathKey(path)}/${field}`,
          value,
          readOnly: editing.readOnly,
        };
        return lines === 1 ? (
          <input
            {...shared}
            autoComplete="off"
            spellCheck={!mono}
            onChange={(event) => {
              onText(event.target.value);
            }}
          />
        ) : (
          <textarea
            {...shared}
            rows={lines}
            onChange={(event) => {
              onText(event.target.value);
            }}
          />
        );
      }}
    </Field>
  );
}

function PerformerField({
  step,
  roles,
  editing,
}: {
  step: DraftStep;
  roles: readonly DraftRole[];
  editing: Editing;
}): React.JSX.Element | null {
  const { performer } = step;
  if (performer === undefined) return null;
  const known = roles.some((role) => role.id === performer.role);
  return (
    <Field
      label="pos.procedures.edit.performer"
      {...(performer.role === NOBODY ? { hint: 'pos.procedures.edit.missing.performer' } : {})}
    >
      {(ids) => (
        <select
          {...ids}
          className="pos-input"
          name={pathKey(performer.path)}
          value={performer.role}
          disabled={editing.readOnly}
          onChange={(event) => {
            editing.onChange(assign(editing.document, step, event.target.value));
          }}
        >
          {known ? null : <option value={performer.role}>{performer.role}</option>}
          {roles.map((role) => (
            <option key={role.id} value={role.id}>
              {role.label === '' ? role.id : role.label}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}

function Branch({ branch, editing }: { branch: DraftBranch; editing: Editing }): React.JSX.Element {
  return (
    <div className="pos-dedit__branch" data-path={pathKey(branch.path)} tabIndex={-1}>
      <p className="pos-dedit__branchTo">
        <Msg id="pos.procedures.edit.branchTo" values={{ step: branch.to }} />
      </p>
      <Settle path={branch.path} suggestion={branch.suggestion} editing={editing} />
      <TextField
        label="pos.procedures.edit.when"
        hint="pos.procedures.edit.when.hint"
        value={branch.when}
        path={branch.path}
        field="when"
        editing={editing}
        mono
      />
    </div>
  );
}

function StepRow({
  step,
  roles,
  editing,
}: {
  step: DraftStep;
  roles: readonly DraftRole[];
  editing: Editing;
}): React.JSX.Element {
  const type = TYPE_COPY[step.type];
  return (
    <Row
      of={step}
      title={step.name === '' ? step.id : step.name}
      kind={type === undefined ? step.type : <Msg id={type} />}
    >
      <TextField
        label="pos.procedures.edit.stepName"
        value={step.name}
        path={step.path}
        field="name"
        editing={editing}
      />
      {step.instructions === undefined ? null : (
        <TextField
          label="pos.procedures.edit.instructions"
          value={step.instructions}
          path={step.path}
          field="instructions"
          editing={editing}
          lines={3}
        />
      )}
      <PerformerField step={step} roles={roles} editing={editing} />
      <Settle path={step.path} suggestion={step.suggestion} editing={editing} />
      {step.branches.map((branch) => (
        <Branch key={pathKey(branch.path)} branch={branch} editing={editing} />
      ))}
    </Row>
  );
}

function RoleRow({ role, editing }: { role: DraftRole; editing: Editing }): React.JSX.Element {
  if (role.id === NOBODY && role.suggestion !== undefined) {
    return (
      <Row of={role} title={role.label}>
        <p className="pos-dedit__missing">
          <Msg id="pos.procedures.edit.missing.people" />
        </p>
      </Row>
    );
  }
  return (
    <Row of={role} title={role.label === '' ? role.id : role.label}>
      <TextField
        label="pos.procedures.edit.roleName"
        value={role.label}
        path={role.path}
        field="label"
        editing={editing}
      />
      <TextField
        label="pos.procedures.edit.mapping"
        hint="pos.procedures.edit.mapping.hint"
        value={role.mapping}
        path={role.path}
        field="binding"
        toValue={bindingOf}
        editing={editing}
        mono
      />
      <Settle path={role.path} suggestion={role.suggestion} editing={editing} />
    </Row>
  );
}

function RuleRow({ rule, editing }: { rule: DraftRule; editing: Editing }): React.JSX.Element {
  const title = rule.label === '' ? rule.id : rule.label;
  return (
    <Row
      of={rule}
      title={title}
      // A rule is often named after the step that meets it; saying it twice helps nobody.
      {...(rule.step === title
        ? {}
        : { kind: <Msg id="pos.procedures.edit.metAt" values={{ step: rule.step }} /> })}
    >
      <TextField
        label="pos.procedures.edit.ruleName"
        value={rule.label}
        path={rule.path}
        field="label"
        editing={editing}
      />
      {rule.when === undefined ? null : (
        <TextField
          label="pos.procedures.edit.when"
          hint="pos.procedures.edit.when.hint"
          value={rule.when}
          path={rule.path}
          field="when"
          editing={editing}
          mono
        />
      )}
      <Settle path={rule.path} suggestion={rule.suggestion} editing={editing} />
    </Row>
  );
}

function Group({
  title,
  ordered = false,
  children,
}: {
  title: MessageId;
  ordered?: boolean;
  children: readonly ReactNode[];
}): React.JSX.Element | null {
  const headingId = useId();
  if (children.length === 0) return null;
  const List = ordered ? 'ol' : 'ul';
  return (
    <section className="pos-dedit__group" aria-labelledby={headingId}>
      <h3 id={headingId} className="pos-eyebrow">
        <Msg id={title} />
      </h3>
      <List className="pos-dedit__rows">{children}</List>
    </section>
  );
}

export function DraftSteps({
  document,
  model = modelOf(document),
  readOnly,
  onChange,
}: Editing & { model?: DraftModel }): React.JSX.Element {
  const t = useT();
  const editing: Editing = { document, readOnly, onChange };
  const empty = model.steps.length + model.roles.length + model.rules.length === 0;
  return (
    <div role="group" aria-label={t('pos.procedures.edit.view.steps')} data-testid="draft-steps">
      {empty ? (
        <p className="pos-help">
          <Msg id="pos.procedures.edit.noSteps" />
        </p>
      ) : null}
      <Group title="pos.procedures.edit.steps" ordered>
        {model.steps.map((step) => (
          <StepRow key={pathKey(step.path)} step={step} roles={model.roles} editing={editing} />
        ))}
      </Group>
      <Group title="pos.procedures.edit.roles">
        {model.roles.map((role) => (
          <RoleRow key={pathKey(role.path)} role={role} editing={editing} />
        ))}
      </Group>
      <Group title="pos.procedures.edit.rules">
        {model.rules.map((rule) => (
          <RuleRow key={pathKey(rule.path)} rule={rule} editing={editing} />
        ))}
      </Group>
      <p className="pos-pcard__note">
        <Msg id="pos.procedures.edit.stepsNote" />
      </p>
    </div>
  );
}
