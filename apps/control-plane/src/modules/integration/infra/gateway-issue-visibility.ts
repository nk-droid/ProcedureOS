import type { GatewayCall, JiraClient } from '@procedureos/atlassian-gateway';
import type { TrustedContext } from '@procedureos/contracts';
import type { IssueVisibility } from '../app/ports.js';

export type VisibilityJiraClients = (call: GatewayCall) => Pick<JiraClient, 'visibleIssueIds'>;

/**
 * The browse proof over the S15 gateway: one `id in (...)` search as the signed-in user
 * (`DISPLAY_READ`, S15 design §7.4). Only people, and agents acting for them, have the right to
 * prove access; an app or job principal sees nothing, and a gateway failure fails closed (nothing
 * is visible).
 */
export function gatewayIssueVisibility(jira: VisibilityJiraClients): IssueVisibility {
  return {
    async visibleIssues(ctx: TrustedContext, issueIds) {
      const person =
        ctx.principal.type === 'USER' || ctx.principal.type === 'AGENT_ON_BEHALF_OF_USER';
      if (!person || issueIds.length === 0) return new Map();
      try {
        const { visible } = await jira({
          ctx,
          operationClass: 'DISPLAY_READ',
          as: 'USER',
        }).visibleIssueIds(issueIds);
        return new Map(
          visible.map(({ id, key, statusName, statusCategory }) => [
            id,
            { key, statusName, statusCategory },
          ]),
        );
      } catch {
        return new Map();
      }
    },
  };
}
