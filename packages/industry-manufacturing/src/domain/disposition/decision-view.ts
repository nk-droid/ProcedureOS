import { QualificationDisposition } from '@procedureos/contracts';
import type { QualificationDecisionView, QualificationSubjectKind } from '@procedureos/contracts';
import { qualificationIRView } from './policy-model.js';

/*
 * The pinned IR's view of one runtime decision (T13-018): the dispositions the outcome of its
 * matched rules permits and the subject kind of the qualification scope, read from the canonical IR
 * (never from PDL or code). The runtime's route must be an outcome of the rules it matched (or the
 * rule set's `otherwise` when none matched); anything else answers `null` and fails closed.
 */

/** IR / PDL scope kinds → subject kinds (S13-DR-002). */
const SUBJECT_KINDS: Readonly<Record<string, QualificationSubjectKind>> = {
  component_revision: 'COMPONENT_REVISION',
  component_family: 'COMPONENT_FAMILY',
  manufacturing_process: 'MANUFACTURING_PROCESS',
  COMPONENT_REVISION: 'COMPONENT_REVISION',
  COMPONENT_FAMILY: 'COMPONENT_FAMILY',
  MANUFACTURING_PROCESS: 'MANUFACTURING_PROCESS',
};

export function decisionView(
  ir: unknown,
  decision: { readonly matchedRuleIds: readonly string[]; readonly route: string },
): QualificationDecisionView | null {
  const parsed = qualificationIRView(ir);
  if (!parsed.ok) return null;
  const rules = parsed.view.decisionRules;
  if (rules === null) return null;
  const matched = new Set(decision.matchedRuleIds);
  const outcomes = [...rules.rules]
    .filter((rule) => matched.has(rule.id))
    .sort((a, b) => a.order - b.order)
    .flatMap((rule) => [rule.outcomes.TRUE, rule.outcomes.UNKNOWN])
    .filter((outcome) => outcome !== 'NEXT');
  const candidates = matched.size === 0 ? [rules.otherwise] : outcomes;
  const outcome = candidates.find((o) => o.route === decision.route);
  if (outcome === undefined) return null;
  const scope = parsed.view.qualificationScope;
  return {
    route: outcome.route,
    permittedDispositions: outcome.permittedDispositions.flatMap((d) => {
      const known = QualificationDisposition.safeParse(d);
      return known.success ? [known.data] : [];
    }),
    subjectKind: scope === null ? null : (SUBJECT_KINDS[scope.subjectKind ?? scope.kind] ?? null),
  };
}
