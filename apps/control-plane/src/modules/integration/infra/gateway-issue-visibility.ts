import type { GatewayCall, JiraClient } from '@procedureos/atlassian-gateway';
import type { TrustedContext } from '@procedureos/contracts';
import type { IssueVisibility } from '../app/ports.js';

export type VisibilityJiraClients = (call: GatewayCall) => Pick<JiraClient, 'visibleIssueIds'>;

/**
 * The browse proof over the S15 gateway: one `id in (...)` search as the signed-in user
 * (`DISPLAY_READ`, S15 design §7.4). Only people have the right to prove access; an app or job
 * principal sees nothing, and a gateway failure fails closed (nothing is visible).
 */
export function gatewayIssueVisibility(jira: VisibilityJiraClients): IssueVisibility {
  return {
    async visibleIssueIds(ctx: TrustedContext, issueIds) {
      if (ctx.principal.type !== 'USER' || issueIds.length === 0) return new Set();
      try {
        const { visible } = await jira({
          ctx,
          operationClass: 'DISPLAY_READ',
          as: 'USER',
        }).visibleIssueIds(issueIds);
        return new Set(visible.map((issue) => issue.id));
      } catch {
        return new Set();
      }
    },
  };
}
