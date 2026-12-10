---
id: ADR-011
title: Context coverage, authoritative negative facts, evaluation principal
status: Proposed
owner: S05
deciders: [architecture-owner, S05, S10, S03]
ratifyBy: 2026-12-12
date: 2026-12-10
decisions: [D-11]
spikes: [SPK-02, SPK-03]
---

# ADR-011 — Context coverage, authoritative negative facts, evaluation principal

`Proposed` stub created by S01 (T01-015). S05 completes it from the draft decision content in
`plans/specs/05-context-engine/design.md` §10 ("ADR-011") and ratifies it through `README.md` (task
T05-003).

## Context

CDR-004, CDR-005, CDR-015 and INV-05 require that a negative or "clear" context value is asserted
only when coverage is provably complete, and that app credentials never widen what a user sees. D-11
proposes that interactive commands evaluate context as the invoking user, while background refresh
may use the app principal only for admin-approved authoritative register scopes, recorded as
`APP_SERVICE_PRINCIPAL` and re-checked for every viewer. Completeness depends on a reliable
last-page signal from Jira search and on verifying the absence of issue security (S05 OQ-2, OQ-3)
[VERIFY: SPK-03]. Note: the S05 draft says "accept 13 Dec after SPK-03", later than the 12 Dec
ratify-by date in S00 requirements.md §8; the S00 date is used here.

## Decision drivers

Requirements in scope (T05-003): CDR-004, CDR-005, CDR-015, D-11. S05 ranks the drivers in the
ratification PR.

## Options considered

| Option                                                                | Description                                                                                   | Assessment                         |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------- |
| A. Per-source coverage; completeness only from authoritative adapters | Last page reached, no truncation, consistent pagination, permission and issue-security checks | Draft: proposed                    |
| B. App-principal completeness at checkpoints                          | Background app snapshots authorize controlled actions                                         | Draft: rejected (contradicts D-11) |
| C. "No results means clear"                                           | Empty search result counts as a negative fact                                                 | Draft: rejected (SRS §8.5)         |

## Decision

To be ratified by 2026-12-12 by S05.

## Consequences

To be completed at ratification.

## Compliance checks

To be completed at ratification.

## Revisit triggers

To be completed at ratification. T05-003 edge case: if Jira search has no reliable last-page signal,
the ADR records the alternate termination rule agreed with S15.

## Evidence

- Required: `spikes/SPK-03-jira-confluence-apis-events.md` Q01 (last-page signal) and Q04 (issue
  security) (currently `OPEN`).
- Required: `spikes/SPK-02-teamwork-graph.md` for the D-11 Graph call path (currently `OPEN`).

## Addenda

None.
