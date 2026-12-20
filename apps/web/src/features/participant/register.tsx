import { EXECUTION_SLOTS } from '../executions/slots.js';
import { ParticipantTasks } from './ParticipantTasks.js';

/** Mounts the participant task view in the execution workspace (T17-022). */
export function registerParticipantSlot(): void {
  EXECUTION_SLOTS.participantTask = ({ runId, stepId, evidenceAccepted = false }) => (
    <ParticipantTasks
      runId={runId}
      {...(stepId === undefined ? {} : { stepId })}
      evidenceAccepted={evidenceAccepted}
    />
  );
}
