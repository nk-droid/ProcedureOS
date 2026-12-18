import type { RegisterAttestationStatus } from '@procedureos/contracts';
import { Msg } from '../../../app/i18n/Msg.js';
import type { MessageId } from '../../../app/i18n/messages.js';
import { usePosQuery } from '../../../app/query/usePosQuery.js';
import { DataBoundary } from '../../../app/state/DataBoundary.js';
import { useCommand } from '../../../app/state/useCommand.js';
import type { CommandController } from '../../../app/state/useCommand.js';
import { WhyDisclosure } from '../../../app/ui/Disclosure.js';
import { Lozenge } from '../../../app/ui/Lozenge.js';
import { PosTime } from '../../../app/ui/PosTime.js';
import { useAccountName } from '../../../app/ui/useAccountName.js';
import { useAdminRoleName } from '../AdminLayout.js';

/*
 * Source settings (design §5.5), R1 part: the issue-security attestation of the authoritative
 * registers (S05 T05-016 thin; architecture R-03). A Jira search run as a user silently leaves out
 * issues protected by issue-level security, so a register's coverage counts as complete only after
 * a Jira administrator has confirmed, through their own read, that no scheme applies to its
 * project. Data: `listIssueSecurityAttestations`; action: `recordIssueSecurityAttestation`. Both
 * need `integrations.manage`; the server refuses anyone else and the refusal renders as denied.
 */

const REGISTER_NAMES: Readonly<Record<string, MessageId>> = {
  qualityFindingRegister: 'pos.admin.sources.register.qualityFindingRegister',
  correctiveActionRegister: 'pos.admin.sources.register.correctiveActionRegister',
};

/** The refusals the command names in a `CUSTOM:` field error. */
const REFUSALS: Readonly<Record<string, MessageId>> = {
  'CUSTOM:JIRA_ADMIN_REQUIRED': 'pos.admin.sources.refused.jiraAdmin',
  'CUSTOM:ISSUE_SECURITY_PRESENT': 'pos.admin.sources.refused.schemePresent',
  'CUSTOM:REGISTER_PROJECT_NOT_FOUND': 'pos.admin.sources.refused.projectMissing',
  'CUSTOM:ISSUE_SECURITY_UNREADABLE': 'pos.admin.sources.refused.unreadable',
};

function AttestedBy({ accountId }: { accountId: string }): React.JSX.Element {
  return <>{useAccountName(accountId)}</>;
}

function RegisterRow({ register }: { register: RegisterAttestationStatus }): React.JSX.Element {
  const name = REGISTER_NAMES[register.registerKey];
  return (
    <tr>
      <th scope="row">{name === undefined ? register.registerKey : <Msg id={name} />}</th>
      {register.status === 'ATTESTED' ? (
        <>
          <td>
            <Lozenge tone="done">
              <Msg id="pos.admin.sources.status.attested" />
            </Lozenge>
          </td>
          <td>
            <AttestedBy accountId={register.attestedBy} />
          </td>
          <td>
            <PosTime instant={register.attestedAt} />
          </td>
        </>
      ) : (
        <>
          <td>
            <Lozenge tone="turn">
              <Msg id="pos.admin.sources.status.notVerified" />
            </Lozenge>
          </td>
          <td colSpan={2}>
            <Msg id="pos.admin.sources.notVerifiedHint" />
          </td>
        </>
      )}
    </tr>
  );
}

function Outcome({
  verify,
}: {
  verify: CommandController<'recordIssueSecurityAttestation'>;
}): React.JSX.Element | null {
  if (verify.phase === 'SUCCEEDED') {
    return (
      <p role="status" className="pos-form__status">
        <Msg id="pos.admin.sources.verified" />
      </p>
    );
  }
  if (verify.phase !== 'REJECTED' && verify.phase !== 'OUTCOME_UNKNOWN') return null;
  const code = verify.error?.fieldErrors.find((f) => f.code in REFUSALS)?.code;
  const id = code === undefined ? undefined : REFUSALS[code];
  return (
    <p role="alert" className="pos-field__error">
      <Msg id={id ?? 'pos.admin.sources.refused.other'} />
    </p>
  );
}

export function SourcesSection(): React.JSX.Element {
  const attestations = usePosQuery('listIssueSecurityAttestations', {});
  const verify = useCommand('recordIssueSecurityAttestation');
  const adminRole = useAdminRoleName();
  return (
    <section className="pos-section" aria-labelledby="pos-sources-security">
      <h2 id="pos-sources-security" className="pos-section__title">
        <Msg id="pos.admin.sources.security.title" />
      </h2>
      <p className="pos-help">
        <Msg id="pos.admin.sources.security.intro" />
      </p>
      <WhyDisclosure>
        <p>
          <Msg id="pos.admin.sources.security.why" />
        </p>
      </WhyDisclosure>
      <DataBoundary query={attestations} target="area" headingLevel={3} requiredRole={adminRole}>
        {(ok) => (
          <>
            <table className="pos-table">
              <thead>
                <tr>
                  <th scope="col">
                    <Msg id="pos.admin.sources.column.register" />
                  </th>
                  <th scope="col">
                    <Msg id="pos.admin.sources.column.status" />
                  </th>
                  <th scope="col">
                    <Msg id="pos.admin.sources.column.by" />
                  </th>
                  <th scope="col">
                    <Msg id="pos.admin.sources.column.at" />
                  </th>
                </tr>
              </thead>
              <tbody>
                {ok.result.registers.map((register) => (
                  <RegisterRow key={register.registerKey} register={register} />
                ))}
              </tbody>
            </table>
            <div className="pos-form__actions">
              <button
                type="button"
                className="pos-button pos-button--primary"
                aria-disabled={verify.submitting || undefined}
                onClick={() => {
                  if (!verify.submitting) verify.submit({ payload: {} });
                }}
              >
                <Msg
                  id={
                    verify.submitting
                      ? 'pos.admin.sources.verifying'
                      : ok.result.registers.every((r) => r.status === 'ATTESTED')
                        ? 'pos.admin.sources.verifyAgain'
                        : 'pos.admin.sources.verify'
                  }
                />
              </button>
            </div>
            <Outcome verify={verify} />
          </>
        )}
      </DataBoundary>
    </section>
  );
}
