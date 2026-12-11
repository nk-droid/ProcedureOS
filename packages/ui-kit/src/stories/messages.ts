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
};
