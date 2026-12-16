import { EXECUTION_SLOTS } from '../executions/slots.js';
import { QualificationPanel } from './QualificationPanel.js';

/** Mounts the qualification decision and record in the execution workspace (T17-028). */
export function registerQualificationSlot(): void {
  EXECUTION_SLOTS.qualification = ({ runId }) => <QualificationPanel runId={runId} />;
}
