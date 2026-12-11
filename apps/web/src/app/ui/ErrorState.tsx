import type { ReactNode } from 'react';
import { ErrorState, NotAvailableState, PermissionDeniedState } from '@procedureos/ui-kit';
import type { StateHeadingLevel } from '@procedureos/ui-kit';
import { PosError, isPosError, mapErrorToUiState } from '../bridge/errors.js';
import type { ErrorContext } from '../bridge/errors.js';
import { Msg, useT } from '../i18n/Msg.js';
import { roleTemplateNameId } from '../i18n/roleNames.js';

/** Any thrown value as a `PosError`; non-client failures (bugs) render as an internal error. */
export function toPosError(error: unknown): PosError {
  if (isPosError(error)) return error;
  return new PosError({
    code: 'INTERNAL_ERROR',
    message: error instanceof Error ? error.message : 'Unknown error',
    retryable: false,
    cause: error,
  });
}

/**
 * The role a refusal names (`remediation.roleKey`), localized when it is a template role. Other
 * keys (permission or role-mapping keys) are not display names, so they give `undefined`.
 */
export function useRequiredRoleName(): (error: PosError) => string | undefined {
  const t = useT();
  return (error) => {
    const roleKey = error.remediation?.roleKey;
    const id = roleKey === undefined ? undefined : roleTemplateNameId(roleKey);
    return id === undefined ? undefined : t(id);
  };
}

export type QueryErrorStateProps = {
  error: unknown;
  context?: ErrorContext;
  onRetry?: () => void;
  retrying?: boolean;
  headingLevel?: StateHeadingLevel;
  /** Shown for a refusal that names no template role, e.g. the area's usual role. */
  requiredRole?: string;
  /** Announce as an alert: only when the failure follows something the user just did. */
  announce?: boolean;
  actions?: ReactNode;
};

/**
 * A failed read per the error table (design §7) in the ui-kit state components: an area refusal
 * names the role to ask for, a hidden or missing resource is "not available" (INV-11), anything
 * else is an `ErrorState` with the code's (or server's more specific) message, the remediation,
 * the correlation ID and a retry.
 */
export function QueryErrorState({
  error,
  context = { operation: 'query' },
  onRetry,
  retrying = false,
  headingLevel = 2,
  requiredRole,
  announce = false,
  actions,
}: QueryErrorStateProps): React.JSX.Element {
  const roleName = useRequiredRoleName();
  const posError = toPosError(error);
  const view = mapErrorToUiState(posError, context);
  if (view.state === 'PERMISSION_DENIED') {
    const role = roleName(posError) ?? requiredRole;
    return (
      <PermissionDeniedState
        headingLevel={headingLevel}
        {...(role === undefined ? {} : { requiredRole: role })}
        {...(actions === undefined ? {} : { actions })}
      />
    );
  }
  if (view.state === 'NOT_AVAILABLE') {
    return (
      <NotAvailableState
        headingLevel={headingLevel}
        {...(actions === undefined ? {} : { actions })}
      />
    );
  }
  return (
    <ErrorState
      headingLevel={headingLevel}
      tone={view.state === 'ERROR' ? 'danger' : 'warning'}
      title={<Msg id={view.titleId} />}
      message={<Msg id={view.messageId} />}
      {...(view.remediationId === undefined
        ? {}
        : { remediation: <Msg id={view.remediationId} /> })}
      {...(view.correlationId === undefined ? {} : { correlationId: view.correlationId })}
      {...(onRetry === undefined ? {} : { onRetry, retrying })}
      {...(actions === undefined ? {} : { actions })}
      announce={announce}
    />
  );
}
