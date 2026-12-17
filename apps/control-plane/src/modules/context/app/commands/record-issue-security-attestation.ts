import {
  RecordIssueSecurityAttestationPayload,
  RecordIssueSecurityAttestationResult,
} from '@procedureos/contracts';
import type { RecordIssueSecurityAttestationResult as Result } from '@procedureos/contracts';
import { DomainRejection, defineCommand, fieldError } from '@procedureos/kernel';
import type { HandlerResult } from '@procedureos/kernel';
import { upsertRegisterAttestation } from '../../infra/attestation-repository.js';
import { IssueSecurityCheckError } from '../../ports/issue-security.port.js';
import type {
  AttestedRegister,
  IssueSecurityCheck,
  IssueSecurityCheckFailure,
  ProjectIssueSecurity,
} from '../../ports/issue-security.port.js';

export type IssueSecurityAttestationDeps = {
  /** The bound registers an attestation covers (the S19 quality registers in R1). */
  readonly registers: readonly AttestedRegister[];
  readonly issueSecurity: IssueSecurityCheck;
};

/** A refusal the caller can tell apart: the reason travels as a `CUSTOM:` field error too. */
function refused(
  code: 'SOURCE_ACCESS_DENIED' | 'PRECONDITION_FAILED' | 'SOURCE_UNAVAILABLE',
  reason: string,
) {
  return new DomainRejection(code, {
    fieldErrors: [fieldError(['payload'], `CUSTOM:${reason}`)],
    reason,
  });
}

function checkRejection(code: IssueSecurityCheckFailure): DomainRejection {
  switch (code) {
    case 'JIRA_ADMIN_REQUIRED':
      return refused('SOURCE_ACCESS_DENIED', 'JIRA_ADMIN_REQUIRED');
    case 'PROJECT_NOT_FOUND':
      return refused('PRECONDITION_FAILED', 'REGISTER_PROJECT_NOT_FOUND');
    case 'UNAVAILABLE':
      return refused('SOURCE_UNAVAILABLE', 'ISSUE_SECURITY_UNREADABLE');
  }
}

/**
 * `recordIssueSecurityAttestation` (S05 design §4.6, T05-016 thin; architecture R-03): a Jira
 * administrator confirms, through their own API read, that no issue-security scheme applies to
 * any bound register's project, and each register's attestation is recorded (or replaced) with
 * `verifiedViaApi`. Resolution then reports `ATTESTED` for every viewer, so a register's coverage
 * can be complete without each viewer being an admin. Nothing is recorded when the read is refused
 * (`JIRA_ADMIN_REQUIRED`), when a project has a scheme (`ISSUE_SECURITY_PRESENT`) or when Jira
 * cannot answer. Requires `integrations.manage`; users only.
 */
export function recordIssueSecurityAttestationCommand(deps: IssueSecurityAttestationDeps) {
  return defineCommand({
    name: 'recordIssueSecurityAttestation',
    payload: RecordIssueSecurityAttestationPayload,
    result: RecordIssueSecurityAttestationResult,
    permission: 'integrations.manage',
    allowedPrincipals: ['USER'],

    async handler(ctx): Promise<HandlerResult<Result>> {
      const { trusted } = ctx;
      if (trusted.principal.type !== 'USER') {
        throw new DomainRejection('FORBIDDEN', { reason: 'USER_PRINCIPAL_REQUIRED' });
      }
      if (deps.registers.length === 0) {
        throw refused('PRECONDITION_FAILED', 'NO_REGISTERS_BOUND');
      }
      const projectKeys = [...new Set(deps.registers.map((r) => r.projectKey))].sort();
      let checked: Readonly<Record<string, ProjectIssueSecurity>>;
      try {
        checked = await deps.issueSecurity.check(trusted, projectKeys);
      } catch (error) {
        if (error instanceof IssueSecurityCheckError) throw checkRejection(error.code);
        throw error;
      }
      const project = (key: string): ProjectIssueSecurity => {
        const found = checked[key];
        if (found === undefined) throw checkRejection('UNAVAILABLE');
        return found;
      };
      if (projectKeys.some((key) => project(key).scheme !== 'NONE')) {
        throw refused('PRECONDITION_FAILED', 'ISSUE_SECURITY_PRESENT');
      }
      const registers = [];
      for (const register of [...deps.registers].sort((a, b) =>
        a.registerKey.localeCompare(b.registerKey),
      )) {
        registers.push(
          await upsertRegisterAttestation(
            ctx.tx,
            trusted.tenantId,
            {
              registerKey: register.registerKey,
              projectIds: [project(register.projectKey).projectId],
              attestedBy: trusted.principal.accountId,
              verifiedViaApi: true,
            },
            ctx.now,
          ),
        );
      }
      return { result: { registers }, revisions: {} };
    },
  });
}
