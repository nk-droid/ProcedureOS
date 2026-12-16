import type { QualificationPublicationDiagnostic } from '@procedureos/contracts';
import { qualificationIRView, readProcedurePolicy } from '../disposition/policy-model.js';

/*
 * The decision-authority boundary (T13-023, BND-001, S13-DR-065/066). Every qualification
 * procedure declares who holds the decision; R1 records internal decisions only and labels them
 * as such. The publication check runs on the compiled IR before a version is published (design
 * §12 P11) and blocks a qualification procedure that does not declare its authority.
 */

const QUALIFYING = new Set(['QUALIFIED', 'QUALIFIED_WITH_RESTRICTIONS']);
/** A well-formed placeholder: the check reads policy shape only, never a version. */
const CHECK_VERSION_ID = 'pv_00000000000000000000000000';

const diagnostic = (
  code: QualificationPublicationDiagnostic['code'],
  severity: QualificationPublicationDiagnostic['severity'],
  path: string,
): QualificationPublicationDiagnostic => ({
  code,
  severity,
  path,
  messageKey: `pos.qualification.publication.${code}`,
});

/** BND-001 diagnostics for a compiled IR; empty when it is not a qualification procedure. */
export function publicationCheck(
  ir: unknown,
  options: { readonly externalAuthorityEnabled: boolean },
): QualificationPublicationDiagnostic[] {
  const parsed = qualificationIRView(ir);
  // A malformed IR is the compiler's to report.
  if (!parsed.ok) return [];
  const view = parsed.view;
  const rules = view.decisionRules;
  const outcomes =
    rules === null ? [] : [rules.otherwise, ...rules.rules.map((r) => r.outcomes.TRUE)];
  const qualifying =
    view.qualificationScope !== null ||
    outcomes.some((o) => o.permittedDispositions.some((d) => QUALIFYING.has(d)));
  if (!qualifying) return [];

  const authority = view.decisionAuthority;
  if (authority === null) {
    return [diagnostic('QUALIFICATION_AUTHORITY_MISSING', 'ERROR', '/decisionAuthority')];
  }
  const diagnostics: QualificationPublicationDiagnostic[] = [];
  const external = authority.mode === 'EXTERNAL_SYSTEM';
  if (external && !options.externalAuthorityEnabled) {
    diagnostics.push(
      diagnostic('QUALIFICATION_EXTERNAL_AUTHORITY_DISABLED', 'ERROR', '/decisionAuthority/mode'),
    );
  }
  if (authority.consumingProcess === null) {
    // An internal record changes nothing outside ProcedureOS; the reference procedure names no
    // consuming process, so the gap is reported but does not block it.
    diagnostics.push(
      diagnostic(
        'QUALIFICATION_CONSUMING_PROCESS_MISSING',
        external ? 'ERROR' : 'WARNING',
        '/decisionAuthority/consumingProcess',
      ),
    );
  }
  const policy = readProcedurePolicy(ir, CHECK_VERSION_ID);
  if (!policy.ok && policy.reasons.includes('POLICY_UNSUPPORTED')) {
    for (const path of policy.paths) {
      diagnostics.push(diagnostic('QUALIFICATION_POLICY_UNSUPPORTED', 'ERROR', path));
    }
  }
  return diagnostics;
}
