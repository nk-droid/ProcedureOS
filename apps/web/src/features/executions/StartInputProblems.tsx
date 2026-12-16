import { Msg } from '../../app/i18n/Msg.js';
import type { MessageId } from '../../app/i18n/messages.js';
import { fieldErrorMessageId } from '../../app/state/fieldErrors.js';
import type { CommandController } from '../../app/state/useCommand.js';

/*
 * Which start input the server refused and why, in words. A refused start (`VALIDATION_FAILED`)
 * names inputs by path (`payload.inputs.supplierSiteId`); the generic panel says only "check the
 * fields", so this list says which ones. The owner's `INPUT_REQUIRED` reads as "required".
 */

const INPUT_LABELS: Readonly<Record<string, MessageId>> = {
  qualificationRequestKey: 'pos.execution.start.issue',
  supplierId: 'pos.execution.start.supplier',
  supplierSiteId: 'pos.execution.start.site',
  receivingPlantId: 'pos.execution.start.plant',
  componentId: 'pos.execution.start.component',
  componentRevision: 'pos.execution.start.revision',
  declaredCriticality: 'pos.execution.start.criticality',
};
const PREFIX = 'payload.inputs.';
const LABEL_SEP = ': ';

const messageOf = (code: string): MessageId =>
  code === 'CUSTOM:INPUT_REQUIRED' ? 'pos.validation.required' : fieldErrorMessageId(code);

export function StartInputProblems({
  command,
}: {
  command: CommandController<'startExecution'>;
}): React.JSX.Element | null {
  if (command.phase !== 'REJECTED' || command.error?.code !== 'VALIDATION_FAILED') return null;
  const problems = command.error.fieldErrors.filter((error) => error.path.startsWith(PREFIX));
  if (problems.length === 0) return null;
  return (
    <ul role="alert" className="pos-field__error" data-testid="start-input-problems">
      {problems.map((error) => {
        const name = error.path.slice(PREFIX.length);
        const label = Object.hasOwn(INPUT_LABELS, name) ? INPUT_LABELS[name] : undefined;
        return (
          <li key={`${error.path}:${error.code}`}>
            {label === undefined ? <code className="pos-code">{name}</code> : <Msg id={label} />}
            {LABEL_SEP}
            <Msg id={messageOf(error.code)} />
          </li>
        );
      })}
    </ul>
  );
}
