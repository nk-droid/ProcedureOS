import type { Instant } from '@procedureos/contracts';
import type {
  ContactRoleRef,
  ExplanationNodeView,
  FactView,
  ObligationView,
  PermissionFilteredExplanationView,
  PermittedExplanationNodeView,
  SourceCoverageView,
} from '../views/trace.js';

/*
 * Trace, coverage and obligation fixtures for F-ADVERSE and F-UNKNOWN. Server message keys
 * resolve via `STORY_MESSAGES_EN`.
 */

const at = (iso: string): Instant => iso as Instant;

export const QUALITY_ENGINEER: ContactRoleRef = {
  roleKey: 'supplier_quality_engineer',
  displayName: 'Supplier quality engineer',
};

export const COVERAGE_JIRA_COMPLETE: SourceCoverageView = {
  sourceLabel: 'Jira — NCR project',
  state: 'COMPLETE_WITHIN_DECLARED_SCOPE',
  declaredScope: { messageKey: 'pos.fixture.coverage.jiraScope' },
  accessContext: 'INVOKING_USER',
};

export const COVERAGE_CONFLUENCE_COMPLETE: SourceCoverageView = {
  sourceLabel: 'Confluence — Supplier Quality',
  state: 'COMPLETE_WITHIN_DECLARED_SCOPE',
  declaredScope: { messageKey: 'pos.fixture.coverage.confluenceScope' },
  accessContext: 'APP_SERVICE_PRINCIPAL',
};

export const COVERAGE_REGISTRY_UNAVAILABLE: SourceCoverageView = {
  sourceLabel: 'Certification registry',
  state: 'UNAVAILABLE',
  declaredScope: { messageKey: 'pos.fixture.coverage.registryScope' },
  accessContext: 'APP_SERVICE_PRINCIPAL',
};

export const COVERAGE_CONFLUENCE_LIMITED: SourceCoverageView = {
  ...COVERAGE_CONFLUENCE_COMPLETE,
  state: 'ACCESS_LIMITED',
  accessContext: 'INVOKING_USER',
};

export const FACT_KNOWN_NCR: FactView = {
  restricted: false,
  state: 'known',
  value: { kind: 'TEXT', text: 'NCR-204 (open)' },
  queryMethod: 'TEAMWORK_GRAPH',
  verificationStatus: 'VERIFIED_BY_AUTHORITATIVE_SOURCE',
  provenanceClass: 'AUTHORITATIVE_SOURCE',
  accessContext: 'INVOKING_USER',
};

/** F-UNKNOWN: the registry did not answer, so the fact is unknown, never "none". */
export const FACT_UNKNOWN_SITE_CERT: FactView = {
  restricted: false,
  state: 'unknown',
  unknownReason: { messageKey: 'pos.fixture.trace.unknownReason' },
  queryMethod: 'DIRECT_SOURCE_API',
};

export const FACT_STALE_SITE_CERT: FactView = {
  restricted: false,
  state: 'stale',
  checkedAt: at('2026-12-14T09:30:00.000Z'),
};

export const FACT_CONFLICT_SITE_CERT: FactView = { restricted: false, state: 'conflict' };

export const FACT_RESTRICTED: FactView = { restricted: true, contactRole: QUALITY_ENGINEER };

const factNode = (
  fact: FactView,
  nodeId: string,
  messageKey: string,
): PermittedExplanationNodeView => ({
  nodeId,
  kind: 'FACT',
  restricted: false,
  text: { messageKey },
  fact,
  at: at('2026-12-16T09:12:00.000Z'),
  queryMethod: 'TEAMWORK_GRAPH',
  verificationStatus: 'VERIFIED_BY_AUTHORITATIVE_SOURCE',
  provenanceClass: 'AUTHORITATIVE_SOURCE',
});

const chain = (facts: readonly ExplanationNodeView[]): readonly ExplanationNodeView[] => [
  {
    nodeId: 'dec_step4',
    kind: 'DECISION',
    restricted: false,
    text: { messageKey: 'pos.fixture.trace.decision' },
    at: at('2026-12-16T09:12:30.000Z'),
    children: [
      {
        nodeId: 'eva_xray',
        kind: 'EVIDENCE_ASSESSMENT',
        restricted: false,
        text: { messageKey: 'pos.fixture.trace.assessment' },
        children: [
          {
            nodeId: 'obl_xray',
            kind: 'OBLIGATION',
            restricted: false,
            text: { messageKey: 'pos.fixture.trace.obligation', params: { lot: 'L-2291' } },
            children: [
              {
                nodeId: 'rul_ncr_xray',
                kind: 'RULE',
                restricted: false,
                text: { messageKey: 'pos.fixture.trace.rule' },
                sourceLink: { href: '/rules/rul_ncr_xray', label: 'Rule R-17 (version 3)' },
                children: [
                  {
                    nodeId: 'cls_sop12_42',
                    kind: 'CLAUSE',
                    restricted: false,
                    text: { messageKey: 'pos.fixture.trace.clause' },
                    sourceLink: {
                      href: '/sources/confluence/sop-12',
                      label: 'SOP-12 Supplier castings, §4.2',
                    },
                    children: facts,
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  },
];

/** F-ADVERSE "Show reasoning": every node permitted, fact from Teamwork Graph. */
export const EXPLANATION_FULL: PermissionFilteredExplanationView = {
  decisionId: 'dec_01JF4A7Q2V8M3K9X5T6R1N0P2C',
  evaluatedAt: at('2026-12-16T09:12:30.000Z'),
  decisionRevision: 7,
  obligationRevision: 3,
  nodes: chain([factNode(FACT_KNOWN_NCR, 'fct_ncr', 'pos.fixture.trace.factNcr')]),
  coverage: [COVERAGE_JIRA_COMPLETE, COVERAGE_CONFLUENCE_COMPLETE],
  freshness: { checkedAt: at('2026-12-16T09:12:00.000Z'), state: 'FRESH', toleranceSeconds: 900 },
};

/** The same chain with one fact restricted and the F-UNKNOWN certification fact. */
export const EXPLANATION_PARTIAL: PermissionFilteredExplanationView = {
  ...EXPLANATION_FULL,
  nodes: chain([
    { nodeId: 'fct_hidden', kind: 'FACT', restricted: true, contactRole: QUALITY_ENGINEER },
    {
      ...factNode(FACT_UNKNOWN_SITE_CERT, 'fct_site_cert', 'pos.fixture.trace.factSiteCert'),
      queryMethod: 'DIRECT_SOURCE_API',
      verificationStatus: 'NOT_VERIFIABLE',
    },
  ]),
  coverage: [COVERAGE_JIRA_COMPLETE, COVERAGE_REGISTRY_UNAVAILABLE],
  freshness: { checkedAt: at('2026-12-16T07:05:00.000Z'), state: 'STALE', toleranceSeconds: 900 },
};

/** Nothing the viewer may see: only the action-oriented message renders. */
export const EXPLANATION_ALL_RESTRICTED: PermissionFilteredExplanationView = {
  ...EXPLANATION_FULL,
  nodes: [
    { nodeId: 'dec_hidden', kind: 'DECISION', restricted: true, contactRole: QUALITY_ENGINEER },
  ],
};

export const OBLIGATION_GATE: ObligationView = {
  obligationId: 'obl_fair',
  label: { messageKey: 'pos.fixture.obligation.firstArticle' },
  status: 'SATISFIED',
  lifecycle: 'EXECUTION_GATE',
  requiredEvidence: [{ messageKey: 'pos.fixture.obligation.fairEvidence' }],
};

/** Context-activated by NCR-204; the rule source is restricted for this viewer. */
export const OBLIGATION_ACTIVATED: ObligationView = {
  obligationId: 'obl_xray',
  label: { messageKey: 'pos.fixture.obligation.xray' },
  status: 'ACTIVE',
  lifecycle: 'QUALIFICATION_CONDITION',
  activatingFinding: {
    restricted: false,
    label: 'NCR-204 Porosity in HB-200 housing wall',
    link: {
      href: '/qualification/findings/qfd_ncr204',
      label: 'NCR-204 Porosity in HB-200 housing wall',
    },
  },
  activatingRule: { restricted: true, contactRole: QUALITY_ENGINEER },
  requiredEvidence: [{ messageKey: 'pos.fixture.obligation.xrayEvidence' }],
};
