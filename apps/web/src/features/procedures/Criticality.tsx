import { Msg } from '../../app/i18n/Msg.js';
import type { MessageId } from '../../app/i18n/messages.js';

/** A procedure's criticality in words (`HIGH` → "High"); an unknown value is shown as it came. */
const CRITICALITY_LABELS: Readonly<Record<string, MessageId>> = {
  LOW: 'pos.procedures.criticality.low',
  STANDARD: 'pos.procedures.criticality.standard',
  HIGH: 'pos.procedures.criticality.high',
  CRITICAL: 'pos.procedures.criticality.critical',
};

export function CriticalityLabel({ value }: { value: string }): React.JSX.Element {
  const id = CRITICALITY_LABELS[value];
  return id === undefined ? <>{value}</> : <Msg id={id} />;
}
