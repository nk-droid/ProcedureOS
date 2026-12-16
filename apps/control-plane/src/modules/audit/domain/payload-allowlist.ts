/**
 * Payload fields a summary may show, per audit action (S12 design §4.2, AUD-008). A field is
 * shown only when listed here and its value is a short scalar; an action with no entry has an
 * empty summary, so a new command can never leak its payload through the timeline by omission.
 */
export const PAYLOAD_ALLOWLIST: Readonly<Record<string, readonly string[]>> = {
  submitEvidence: ['runId', 'obligationId'],
  recordEvidenceAssessment: ['evidenceId', 'obligationId', 'method', 'acceptance'],
  requestEvidenceVerification: ['evidenceId', 'obligationId', 'verifierKey'],
};

export type SummaryValue = string | number | boolean;

const MAX_VALUE = 200;

/** The allow-listed scalar fields of `payload` for `action`; nothing else survives. */
export function summarizePayload(action: string, payload: unknown): Record<string, SummaryValue> {
  const allowed = Object.hasOwn(PAYLOAD_ALLOWLIST, action) ? PAYLOAD_ALLOWLIST[action] : undefined;
  if (allowed === undefined || typeof payload !== 'object' || payload === null) return {};
  const out: Record<string, SummaryValue> = {};
  for (const key of allowed) {
    const value = (payload as Record<string, unknown>)[key];
    if (typeof value === 'string') out[key] = value.slice(0, MAX_VALUE);
    else if (typeof value === 'number' || typeof value === 'boolean') out[key] = value;
  }
  return out;
}
