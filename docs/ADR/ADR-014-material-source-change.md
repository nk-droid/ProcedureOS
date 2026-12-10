---
id: ADR-014
title: Material source change, effective time, holds, migration freshness
status: Proposed
owner: S14
deciders: [architecture-owner, S14, S06, S09, S10, S12, S13]
ratifyBy: 2026-12-15
date: 2026-12-10
decisions: []
spikes: [SPK-03]
---

# ADR-014 — Material source change, effective time, holds, migration freshness

`Proposed` stub created by S01 (T01-015). S14 completes it from the draft decision content in
`plans/specs/14-change-migration/design.md` §10.1 and ratifies it through `README.md` (task
T14-001). No S00 `D-nn` decision maps to this ADR.

## Context

Confluence edits reach ProcedureOS asynchronously (trigger delay up to 3 minutes, reconciliation,
manual refresh), while published versions are immutable and runs are pinned (INV-02, INV-03). The
organization needs to restrict risky actions while a source change is unassessed, without rewriting
procedures or history (CHG-001, CHG-003, CHG-007, CHG-009). The draft separates edit, detection,
recording, publication, operational-effective and enforcement times, and introduces operational
holds that only an explicit authorized command can release. Confluence event names, payloads and
delivery delays are unconfirmed until SPK-03 reports [VERIFY: SPK-03].

## Decision drivers

Requirements in scope (T14-001): CHG-001, CHG-003, CHG-007, CHG-009, S14-DR-011, S14-DR-025. S14
ranks the drivers in the ratification PR.

## Options considered

| Option                                                           | Description                                            | Assessment                                                          |
| ---------------------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------- |
| A. Separate `operational_holds` rows queried through `HoldQuery` | Holds evaluated in the controlled action's transaction | Draft: proposed (DD-1); mutating the pinned version or run rejected |
| B. Auto-release on publish, migration or callback                | Implicit release paths                                 | Draft: rejected (prohibited by CHG-009)                             |
| C. Synchronous consumer-defined ports in one DB transaction      | Atomic migration apply                                 | Draft: proposed (DD-5); async event to S10 rejected (non-atomic)    |
| D. AI auto-classification of materiality                         | Model decides materiality                              | Draft: rejected (CHG-001, INV-12); AI output advisory only          |

## Decision

To be ratified by 2026-12-15 by S14.

## Consequences

To be completed at ratification.

## Compliance checks

To be completed at ratification.

## Revisit triggers

To be completed at ratification.

## Evidence

- Required: `spikes/SPK-03-jira-confluence-apis-events.md` Q15 (Confluence page events) and Q16
  (delivery delay) (currently `OPEN`); platform constraint PC-5.

## Addenda

None.
