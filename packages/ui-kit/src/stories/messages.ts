/**
 * English texts for the server-provided message keys used by story fixtures. In the app these
 * keys come from the owners' catalogs; ui-kit only needs them to render stories and tests.
 */
export const STORY_MESSAGES_EN: Readonly<Record<string, string>> = {
  'pos.fixture.restriction.volumeLimit': 'Volume limit',
  'pos.fixture.restriction.volumeLimitBody':
    'Deliveries limited to {units} units per lot until {capa} is verified effective.',
  'pos.fixture.restriction.extraInspection': 'Additional inspection',
  'pos.fixture.restriction.extraInspectionBody': 'Full wall-thickness inspection on receipt.',
  'pos.fixture.finding.applicableReason': 'Same part revision and supplier site as this scope.',
  'pos.fixture.external.failureReason': 'the purchasing system rejected the supplier record',
  'pos.fixture.hold.reason': 'Source procedure changed: porosity acceptance criteria under review',
  'pos.fixture.hold.releaseReviewed': 'The change review is dispositioned',
  'pos.fixture.hold.releaseApproved': 'A quality manager approves the release',
  'pos.fixture.trace.decision': 'Step 4 cannot complete until porosity evidence is accepted',
  'pos.fixture.trace.assessment': 'X-ray porosity report not yet accepted',
  'pos.fixture.trace.obligation': 'Provide an accepted X-ray porosity report for lot {lot}',
  'pos.fixture.trace.rule': 'Open NCR on the same part revision requires X-ray evidence',
  'pos.fixture.trace.clause': 'SOP-12 §4.2: castings with an open porosity NCR need radiography',
  'pos.fixture.trace.factNcr': 'Open nonconformance for HB-200 rev C',
  'pos.fixture.trace.factSiteCert': 'Supplier site certification status',
  'pos.fixture.trace.unknownReason': 'the certification registry did not respond',
  'pos.fixture.coverage.jiraScope': 'NCR project, issues updated in the last 24 months',
  'pos.fixture.coverage.confluenceScope': 'Supplier Quality space, published pages',
  'pos.fixture.coverage.registryScope': 'Certification registry, Brno site record',
  'pos.fixture.obligation.xray': 'X-ray porosity report accepted for the lot',
  'pos.fixture.obligation.firstArticle': 'First-article inspection report',
  'pos.fixture.obligation.xrayEvidence': 'Radiography report (ASTM E505 level 2 or better)',
  'pos.fixture.obligation.fairEvidence': 'Signed first-article inspection report',
};
