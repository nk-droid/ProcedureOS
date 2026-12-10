---
id: ADR-005
title: Event sourcing vs state-plus-audit hybrid
status: Proposed
owner: S02
deciders: [architecture-owner, S02, S09, S10, S12]
ratifyBy: 2026-12-11
date: 2026-12-10
decisions: [D-05]
spikes: []
---

# ADR-005 — Event sourcing vs state-plus-audit hybrid

`Proposed` stub created by S01 (T01-015). S02 completes it from the draft decision content in
`plans/specs/02-platform-kernel/design.md` §10.2 and ratifies it through `README.md` (task T02-044).

## Context

SRS §11.2 needs queryable current status, complete history, replayable decisions and optimistic
concurrency control, within a 12-day R1 timeline. D-05 proposes a state-plus-audit hybrid rather
than full event sourcing: current-state tables with `revision`, insert-only tables for versions,
snapshots, decisions and assessments, an append-only `audit_events` table written in the command
transaction, and domain events published via the outbox. Decision replay (S09) must re-evaluate from
immutable inputs rather than from the audit log.

## Decision drivers

Requirements in scope (T02-044): SRS §22.1 ADR-005, D-05. S02 ranks the drivers in the ratification
PR.

## Options considered

| Option                            | Description                                                                        | Assessment                                                                                          |
| --------------------------------- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| A. Full event sourcing            | Events are the source of truth; projections for reads                              | Draft: rejected (schema-evolution and projection cost beyond R1; complicates RLS)                   |
| B. CRUD + trigger-based audit log | Audit captured by database triggers                                                | Draft: rejected (cannot capture principal, authorization and correlation; bypassable by direct SQL) |
| C. Hybrid state + audit           | Current state with `revision`, insert-only facts, append-only audit, outbox events | Draft: proposed (D-05)                                                                              |

## Decision

To be ratified by 2026-12-11 by S02.

## Consequences

To be completed at ratification.

## Compliance checks

To be completed at ratification. Candidate checks from the draft: audit coverage test over the
command registry; S01 lint for insert-only (I) and append-only (A) tables; S21 INV-02, INV-09,
INV-15.

## Revisit triggers

To be completed at ratification.

## Evidence

- No spike dependency. Evidence is the audit coverage test and the S21 invariant suite.

## Addenda

None.
