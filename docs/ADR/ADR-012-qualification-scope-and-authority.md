---
id: ADR-012
title: Qualification scope, restricted disposition, current-record authority
status: Proposed
owner: S13
deciders: [architecture-owner, S13, S10, S05, S19, S23]
ratifyBy: 2026-12-13
date: 2026-12-10
decisions: [D-24]
spikes: []
---

# ADR-012 — Qualification scope, restricted disposition, current-record authority

`Proposed` stub created by S01 (T01-015). S13 completes it from the draft decision content in
`plans/specs/13-qualification-authority/design.md` §10.1 and ratifies it through `README.md` (task
T13-002).

**Two-stage ratification (S00 ruling R-20):** the D-24 industry-isolation section must be ratified
by 2026-12-12; the full ADR by 2026-12-13 (the `ratifyBy` date above).

## Context

The SRS QLF and BND requirements call for scope-exact qualification, restricted dispositions with
expiry and conditions, and honest authority boundaries between ProcedureOS records and external
systems of record. D-24 requires manufacturing code and content to live in
`packages/industry-manufacturing`, registered through the `IndustryModule` extension interface, with
core packages and modules forbidden by lint rule from importing it. The draft also makes
`INTERNAL_RECORD` the default authority, with external mode requiring a capability check, durable
intent and authoritative acknowledgement or readback.

## Decision drivers

Requirements in scope (T13-002): QLF-002, QLF-011, BND-001, BND-009, S13-DR-085, D-24. S13 ranks the
drivers in the ratification PR.

## Options considered

| Option                                                                          | Description                                          | Assessment                         |
| ------------------------------------------------------------------------------- | ---------------------------------------------------- | ---------------------------------- |
| A. Immutable scope versions; separate current record; default `INTERNAL_RECORD` | Scope-exact qualification with explicit dispositions | Draft: proposed                    |
| B. Single "qualified" flag                                                      | One boolean per supplier/part                        | Draft: rejected (G-12)             |
| C. Supplier-level status                                                        | Qualification without scope                          | Draft: rejected (QLF-002)          |
| D. Best-effort external send                                                    | Push decisions without acknowledgement               | Draft: rejected (BND-003, BND-009) |

## Decision

To be ratified by 2026-12-13 by S13 (D-24 industry-isolation section by 2026-12-12).

## Consequences

To be completed at ratification.

## Compliance checks

To be completed at ratification. Candidate check: dependency rule R-DEP-04 (industry isolation,
D-24).

## Revisit triggers

To be completed at ratification.

## Evidence

- No spike dependency. Evidence is the R-DEP-04 fixture test and the S13 scope-isolation suite
  (DCA-01).

## Addenda

None.
