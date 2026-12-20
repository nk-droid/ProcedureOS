import { useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { CorrelationIdChip } from '@procedureos/ui-kit';
import { mapErrorToUiState } from '../../app/bridge/errors.js';
import type { PosError } from '../../app/bridge/errors.js';
import { CAPABILITY_PARAMS } from '../../app/capabilities/CapabilitiesProvider.js';
import { Msg } from '../../app/i18n/Msg.js';
import type { MessageId } from '../../app/i18n/messages.js';
import { posKeys } from '../../app/query/keys.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import type { PosQueryData } from '../../app/query/usePosQuery.js';
import { useCommand } from '../../app/state/useCommand.js';
import type { CommandPhase } from '../../app/state/useCommand.js';

/*
 * Interim slice of T17-033 (onboarding wizard): until the wizard's first step exists, Overview
 * offers `claimTenantAdministration` (T03-016) while `getTenantSettings` reports that the tenant
 * has no administrator. The wizard replaces this card. The server decides who may claim; the card
 * only explains the outcome.
 */

/** How a failed claim is presented. */
type FailureKind =
  /** `FORBIDDEN`: the caller may not claim (not a site administrator, or inactive). */
  | 'DENIED'
  /** `PRECONDITION_FAILED`: someone else claimed first; the settings refresh hides the card. */
  | 'ALREADY_CLAIMED'
  /** `SOURCE_UNAVAILABLE`: Atlassian could not say whether the caller is an administrator. */
  | 'CHECK_UNAVAILABLE'
  /** No answer: re-query, and retry only with the same intent key (S17-DR-004). */
  | 'OUTCOME_UNKNOWN'
  | 'FAILED';

const SITE_ADMIN_REQUIRED_KEY = 'pos.tenant.claimRequiresSiteAdmin';

function failureKind(error: PosError, phase: CommandPhase): FailureKind {
  if (phase === 'OUTCOME_UNKNOWN') return 'OUTCOME_UNKNOWN';
  if (error.code === 'FORBIDDEN') return 'DENIED';
  if (error.code === 'PRECONDITION_FAILED') return 'ALREADY_CLAIMED';
  if (error.code === 'SOURCE_UNAVAILABLE') return 'CHECK_UNAVAILABLE';
  return 'FAILED';
}

/** Whether the claim button stays offered after this failure. */
function canRetry(kind: FailureKind): boolean {
  switch (kind) {
    case 'DENIED':
    case 'ALREADY_CLAIMED':
      return false;
    case 'CHECK_UNAVAILABLE':
    case 'OUTCOME_UNKNOWN':
    case 'FAILED':
      return true;
  }
}

/** Extra guidance under the server's message. */
function guidanceId(kind: FailureKind, error: PosError): MessageId | undefined {
  switch (kind) {
    case 'DENIED':
      return error.messageKey === SITE_ADMIN_REQUIRED_KEY
        ? 'pos.onboarding.claim.askSiteAdmin'
        : undefined;
    case 'OUTCOME_UNKNOWN':
      return 'pos.onboarding.claim.outcomeUnknown';
    case 'ALREADY_CLAIMED':
    case 'CHECK_UNAVAILABLE':
    case 'FAILED':
      return undefined;
  }
}

/** Re-reads who administers the tenant; `true` when the caller now does. */
async function callerAdministers(queryClient: QueryClient): Promise<boolean> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: posKeys.all('getTenantSettings') }),
    queryClient.invalidateQueries({ queryKey: posKeys.all('getMyCapabilities') }),
  ]);
  const caps = queryClient.getQueryData<PosQueryData<'getMyCapabilities'>>(
    posKeys.query('getMyCapabilities', CAPABILITY_PARAMS),
  );
  return caps?.result.tenant['tenant.admin'] === 'ALLOWED';
}

export function ClaimAdministrationCard({
  quiet = false,
}: {
  /** Something else is the screen's first action (the sample workspace, on a new install). */
  quiet?: boolean;
}): React.JSX.Element | null {
  const settings = usePosQuery('getTenantSettings', {});
  const queryClient = useQueryClient();
  // Success invalidates settings and capabilities through the data layer (COMMAND_INVALIDATIONS).
  const claim = useCommand('claimTenantAdministration', {
    // No answer: the claim may have happened; re-read before offering the same intent again.
    reconcile: () => callerAdministers(queryClient),
    onFailure: (error) => {
      if (error.code === 'PRECONDITION_FAILED') void callerAdministers(queryClient);
    },
  });

  if (claim.phase === 'SUCCEEDED') {
    return (
      <section className="pos-section" role="status" aria-labelledby="pos-claim-done">
        <h2 id="pos-claim-done" className="pos-section__title">
          <Msg id="pos.onboarding.claim.claimed.title" />
        </h2>
        <p>
          <Msg id="pos.onboarding.claim.claimed.body" />
        </p>
      </section>
    );
  }
  if (settings.data?.result.administrationClaimable !== true) return null;

  const failure = claim.phase === 'REJECTED' || claim.phase === 'OUTCOME_UNKNOWN';
  const kind =
    failure && claim.error !== undefined ? failureKind(claim.error, claim.phase) : undefined;
  const offerClaim = kind === undefined || canRetry(kind);
  return (
    <section className={quiet ? 'pos-home__card' : 'pos-section'} aria-labelledby="pos-claim">
      <h2 id="pos-claim" className={quiet ? 'pos-home__card-title' : 'pos-section__title'}>
        <Msg id="pos.onboarding.claim.title" />
      </h2>
      <p>
        <Msg id="pos.onboarding.claim.body" />
      </p>
      {claim.error === undefined || kind === undefined ? null : (
        <ClaimFailure error={claim.error} kind={kind} />
      )}
      {offerClaim ? (
        <button
          type="button"
          className={quiet ? 'pos-button' : 'pos-button pos-button--primary'}
          aria-disabled={claim.submitting || undefined}
          aria-busy={claim.submitting}
          onClick={() => {
            claim.submit({ payload: {} });
          }}
        >
          <Msg
            id={
              claim.submitting
                ? 'pos.onboarding.claim.submitting'
                : kind === undefined
                  ? 'pos.onboarding.claim.action'
                  : 'pos.state.retry'
            }
          />
        </button>
      ) : null}
    </section>
  );
}

function ClaimFailure({ error, kind }: { error: PosError; kind: FailureKind }): React.JSX.Element {
  const view = mapErrorToUiState(error, { operation: 'command' });
  const guidance = guidanceId(kind, error);
  const remediation = view.remediationId;
  return (
    <div role="alert" data-testid="pos-claim-failure">
      <p>
        <Msg id={view.messageId} />
      </p>
      {guidance === undefined ? null : (
        <p>
          <Msg id={guidance} />
        </p>
      )}
      {remediation === undefined ? null : (
        <p>
          <Msg id={remediation} />
        </p>
      )}
      {view.correlationId === undefined ? null : (
        <CorrelationIdChip correlationId={view.correlationId} />
      )}
    </div>
  );
}
