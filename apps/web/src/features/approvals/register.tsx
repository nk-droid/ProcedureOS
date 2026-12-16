import { EXECUTION_SLOTS } from '../executions/slots.js';
import { ApprovalsPanel } from './ApprovalsPanel.js';

/** Mounts the approvals list and decision dialog in the execution workspace (T17-024). */
export function registerApprovalsSlot(): void {
  EXECUTION_SLOTS.approvals = ({ runId }) => <ApprovalsPanel runId={runId} />;
}
