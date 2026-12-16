import { GatewayError } from '@procedureos/atlassian-gateway';
import { DomainRejection } from '@procedureos/kernel';

/**
 * A gateway failure as the command's rejection (S04 design §4.1): the catalog code carries over
 * (`SOURCE_ACCESS_DENIED`, `NOT_FOUND`, `SOURCE_UNAVAILABLE`, `RATE_LIMITED`, `FORBIDDEN`,
 * `DEPENDENCY_UNAVAILABLE`, …) with the gateway's reason for the rejection audit. Nothing of the
 * page (title, body) is in a gateway error, so none reaches the audit (S04-AC-005). Anything
 * else is rethrown as it is.
 */
export function rethrowAsRejection(error: unknown): never {
  if (error instanceof GatewayError) {
    throw new DomainRejection(error.code, {
      reason: `GATEWAY_${error.detail.policyReason ?? error.code}`,
      messageKey: error.messageKey,
    });
  }
  throw error;
}

/** Runs a gateway call, turning its failure into a rejection. */
export async function viaGateway<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    return rethrowAsRejection(error);
  }
}
