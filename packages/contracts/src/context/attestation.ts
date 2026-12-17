import { z } from 'zod';
import { zInstant } from '../validation/index.js';

/*
 * Issue-security attestations of the authoritative registers (S05 design §4.6, §5.6; T05-016 thin;
 * architecture R-03). A search run as a user silently leaves out issues hidden by
 * issue-level security, so a register's coverage is complete only once someone has confirmed that
 * no issue-security scheme applies to its projects. Only a Jira administrator can read schemes
 * (SPK-03 Q04), so an admin confirms it once through the API and every viewer's resolution then
 * reports `ATTESTED` instead of `UNVERIFIED`.
 */

/** A logical register key of a context profile, such as `qualityFindingRegister`. */
export const zRegisterKey = z
  .string()
  .max(64)
  .regex(/^[a-z][A-Za-z0-9]{0,63}$/);

/** One register's attestation as stored. */
export const RegisterAttestation = z.strictObject({
  registerKey: zRegisterKey,
  status: z.literal('ATTESTED'),
  /** The site's project IDs the check covered. */
  projectIds: z
    .array(
      z
        .string()
        .max(20)
        .regex(/^[0-9]{1,20}$/),
    )
    .min(1)
    .max(20),
  attestedBy: z.string().min(1).max(128),
  attestedAt: zInstant,
  /** `true` when a Jira administrator's API read confirmed that no scheme applies. */
  verifiedViaApi: z.boolean(),
});
export type RegisterAttestation = z.output<typeof RegisterAttestation>;

/** A register no one has attested yet: its coverage stays `UNKNOWN` (`ISSUE_SECURITY_UNVERIFIED`). */
export const RegisterAttestationMissing = z.strictObject({
  registerKey: zRegisterKey,
  status: z.literal('NOT_VERIFIED'),
});

export const RegisterAttestationStatus = z.discriminatedUnion('status', [
  RegisterAttestation,
  RegisterAttestationMissing,
]);
export type RegisterAttestationStatus = z.output<typeof RegisterAttestationStatus>;

/** Every bound register of the tenant, attested or not. */
export const IssueSecurityAttestations = z.strictObject({
  registers: z.array(RegisterAttestationStatus).max(50),
});
export type IssueSecurityAttestations = z.output<typeof IssueSecurityAttestations>;

/** `listIssueSecurityAttestations` — `integrations.manage`, users only; no params. */
export const ListIssueSecurityAttestationsParams = z.strictObject({});

/**
 * `recordIssueSecurityAttestation` — `integrations.manage`, users only; no payload. The invoking
 * user's own Jira read checks every bound register's projects: a non-admin is refused
 * (`JIRA_ADMIN_REQUIRED`) and a project with a scheme is refused (`ISSUE_SECURITY_PRESENT`), so
 * nothing is attested that the API did not confirm.
 */
export const RecordIssueSecurityAttestationPayload = z.strictObject({});
export type RecordIssueSecurityAttestationPayload = z.output<
  typeof RecordIssueSecurityAttestationPayload
>;
export const RecordIssueSecurityAttestationResult = IssueSecurityAttestations;
export type RecordIssueSecurityAttestationResult = IssueSecurityAttestations;
