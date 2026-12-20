/*
 * Sample workspace content the UI knows: the keys of its made-up Jira issues, and example answers
 * for its forms, so nobody has to invent registry numbers to try the story. The values match what
 * the sample's own finished run submitted (control plane `modules/sample`). The server still checks
 * every one of them; an example is only typed in for the person.
 */

/** The runs the walkthrough sends people to. */
export const SAMPLE_EARLY_DECISION_ISSUE = '10101';
export const SAMPLE_RESTRICTED_DECISION_ISSUE = '10102';

/**
 * The key of a made-up sample issue from its ID: `10101` is QR-101 (a qualification request),
 * `10211` is NCR-211 (a finding). `undefined` for an ID the sample does not have.
 */
export function sampleIssueKey(issueId: string): string | undefined {
  const match = /^10([12])(\d{2})$/.exec(issueId);
  if (match === null) return undefined;
  const [, series = '', rest = ''] = match;
  return `${series === '1' ? 'QR' : 'NCR'}-${series}${rest}`;
}

const DAY_MS = 86_400_000;
const DOCUMENT_TYPES = ['REGISTRATION_CERTIFICATE', 'TAX_CERTIFICATE', 'BANK_VERIFICATION'];

type ExampleValue = { readonly text: string; readonly list: readonly string[] };
const text = (value: string): ExampleValue => ({ text: value, list: [] });

/** Example answers for the sample's evidence forms, by contract field name. */
export function sampleEvidenceExamples(scope: {
  readonly supplierId?: string | undefined;
  readonly supplierSiteId?: string | undefined;
}): Readonly<Record<string, ExampleValue>> {
  const documents = DOCUMENT_TYPES.map((documentType) => ({
    documentType,
    issuer: 'Acme registry office',
    issueDate: '2026-01-15',
    expiryDate: '2027-12-31',
    documentRef: 'confluence-page:163901',
    appliesToSupplierId: scope.supplierId,
    appliesToSiteId: scope.supplierSiteId,
  }));
  return {
    legalName: text('Acme Components GmbH'),
    registrationId: text('HRB-204-ACME'),
    documents: text(JSON.stringify(documents, null, 2)),
    containmentActions: text('Suspect lots quarantined; 100% sort at receiving for BRK-17 rev C.'),
    suspectBatchIds: { text: '', list: ['LOT-2026-1201'] },
    quarantinedQuantity: text('240'),
    sortInspectionReportRef: text('confluence-page:163900'),
    // Yesterday: the contract refuses containment evidence that is too old.
    containmentEffectiveAt: text(
      `${new Date(Date.now() - DAY_MS).toISOString().slice(0, 10)}T08:00`,
    ),
    containmentStatus: text('CONTAINED'),
  };
}

/** Example answers for the sample's restricted decision; the follow-up case is its CAPA-88. */
export const SAMPLE_DECISION_EXAMPLE = {
  inspectionPlan: 'RIP-BRK-17-C',
  qualityOwner: 'sample:quality-reviewer',
  followUp: `cap_01KCN${'0'.repeat(15)}CAPA88`,
  rationale: 'Pilot supply only while the open finding and CAPA-88 stay open.',
} as const;
