---
id: ADR-016
title: Data retention, purge, tenant export and deletion
status: Proposed
owner: S22
deciders: [architecture-owner, S22, S03, S12]
ratifyBy: 2027-01-11
date: 2026-12-10
decisions: []
spikes: []
---

# ADR-016 — Data retention, purge, tenant export and deletion

`Proposed` stub created by S01 (T01-015). S22 completes it from the draft inputs in
`plans/specs/22-operations-release/design.md` §5.2 to §5.5 and §10 and ratifies it through
`README.md`. No S00 `D-nn` decision maps to this ADR.

**Ratify-by date:** S00 requirements.md §8 gives "R2 W2". R2 W2 is 11–15 Jan 2027 (S22
implementation plan, "W2 (11–15 Jan) … ADR-016 draft"); it is recorded here as the first day of that
week, 2027-01-11.

## Context

SRS §11.3 and NFR-SEC-010 require retention and purge rules per data class, purge that respects
legal holds and is distinguishable from editing, and tenant-level export and deletion (R2). S00
rulings R-01 and R-02 bring a minimal `LegalHoldQuery` contract and `legal_holds` table into R2 W3
(S12), and define tenant export as the data controller's export, requiring `tenant.admin` plus a
second-person confirmation and never available to agents. The S22 draft routes purge and export
through owner-implemented `RetentionParticipant` ports and a dedicated purger role, with a
two-person rule for destructive tenant-wide actions.

## Decision drivers

Requirements in scope: SRS §11.3, NFR-SEC-010, ADM-006 (backend), S22-DR-071 to S22-DR-077. Open
inputs: S22 Q3 and Q4 (decide by 15 Jan 2027). S22 ranks the drivers in the ratification PR.

## Options considered

| Option                                                                            | Description                               | Assessment                                                                |
| --------------------------------------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------- |
| A. Purge through owner-implemented `RetentionParticipant` + dedicated purger role | Owners delete or tombstone their own rows | Draft: proposed (DD-05)                                                   |
| B. Central SQL purge by operations                                                | Ops scripts delete across tables          | Draft: rejected (S00 table ownership; insert-only grants)                 |
| C. Business purge gated on real legal holds                                       | Purge waits for `LegalHoldQuery`          | Draft: proposed (DD-06); "ignore holds until R3" rejected                 |
| D. Two-person rule for destructive tenant-wide actions                            | Second principal confirms                 | Draft: proposed (DD-07); single admin with a confirmation phrase rejected |
| E. Tenant export as JSONL per table + signed manifest                             | Streamable, verifiable export             | Draft: proposed (DD-08); single JSON or PDF rejected                      |

## Decision

To be ratified by 2027-01-11 by S22.

## Consequences

To be completed at ratification.

## Compliance checks

To be completed at ratification.

## Revisit triggers

To be completed at ratification.

## Evidence

- No spike dependency. Evidence is the S22 retention and export acceptance criteria (S22-AC-034,
  S22-AC-037, S22-AC-038).

## Addenda

None.
