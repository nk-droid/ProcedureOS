import { EXECUTION_SLOTS } from '../executions/slots.js';
import { EvidenceActions } from './EvidenceActions.js';

/** Mounts evidence submission and assessment in the execution workspace (T12-032). */
export function registerEvidenceSlot(): void {
  EXECUTION_SLOTS.evidenceSubmission = ({ runId }) => <EvidenceActions runId={runId} />;
}
