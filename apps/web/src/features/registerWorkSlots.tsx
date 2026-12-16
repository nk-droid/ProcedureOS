import { registerApprovalsSlot } from './approvals/register.js';
import { registerEvidenceSlot } from './evidence/register.js';
import { registerParticipantSlot } from './participant/register.js';
import { registerQualificationSlot } from './qualification/register.js';

/**
 * Fills the execution workspace's slots with the human-work views: the participant task
 * (T17-022), evidence submission (T12-032), approvals (T17-024) and qualification (T17-028). The
 * app entry calls it once; tests register only the slot they exercise.
 */
export function registerWorkSlots(): void {
  registerParticipantSlot();
  registerEvidenceSlot();
  registerApprovalsSlot();
  registerQualificationSlot();
}
