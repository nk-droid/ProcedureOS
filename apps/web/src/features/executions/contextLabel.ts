import type { ExecutionView, PermissionFilteredExplanation } from '@procedureos/contracts';
import type { MessageId } from '../../app/i18n/messages.js';

/**
 * The label that says where the context came from (storyboard 2.2, §5.8): "LIVE · Jira direct"
 * when the facts were read straight from Jira, "LIVE · Teamwork Graph + Jira" when a graph
 * relation attributed them. The server's explanation decides; nothing is shown before it arrives.
 */
export function contextLabelId(
  run: Pick<ExecutionView, 'dataOrigin'>,
  explanation: PermissionFilteredExplanation | undefined,
): MessageId | null {
  if (run.dataOrigin === 'SYNTHETIC') return 'pos.execution.origin.synthetic';
  if (explanation === undefined) return null;
  const facts = explanation.chains.flatMap((chain) => chain.facts);
  if (facts.some((fact) => fact.graphAttributed)) return 'pos.execution.origin.graph';
  if (
    explanation.notices.includes('DIRECT_SOURCE_FALLBACK') ||
    facts.some((fact) => fact.fallbackLabel !== undefined) ||
    facts.length > 0
  ) {
    return 'pos.execution.origin.jiraDirect';
  }
  return null;
}
