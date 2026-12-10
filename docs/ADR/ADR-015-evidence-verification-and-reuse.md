---
id: ADR-015
title: Evidence verification methods, coverage ledger, permitted evidence reuse
status: Proposed
owner: S12
deciders: [architecture-owner, S12, S04, S14]
ratifyBy: 2026-12-14
date: 2026-12-10
decisions: []
spikes: []
---

# ADR-015 — Evidence verification methods, coverage ledger, permitted evidence reuse

`Proposed` stub created by S01 (T01-015). S12 completes it from the draft decision content in
`plans/specs/12-evidence-audit/design.md` §10.2 and §5.6 and ratifies it through `README.md` (task
T12-004). S04 contributes the coverage-ledger section. No S00 `D-nn` decision maps to this ADR.

## Context

BND-005, BND-006 and BND-007 require that "verified" never stands alone: a hash proves content
identity, an attestation proves a reviewer's statement, and a source confirmation proves what a
source said at a given time. The ADR must fix the verification methods (`SUBMITTED_UNVERIFIED`,
`HUMAN_ATTESTED`, `SOURCE_CONFIRMED`, `NOT_VERIFIABLE_BY_CONFIGURED_METHOD`), keep acceptance a
separate decision, state that the S04 coverage ledger is never evidence, and define when evidence
may be reused. S04 and S14 sign off the ledger wording and reuse rules (T12-004).

## Decision drivers

Requirements in scope (T12-004): BND-005, BND-006, BND-007, CHG-008 (contribution), S12-DR-037. S12
ranks the drivers in the ratification PR.

## Options considered

| Option                                                         | Description                                     | Assessment                         |
| -------------------------------------------------------------- | ----------------------------------------------- | ---------------------------------- |
| A. Separate independent-check columns + DB CHECK on acceptance | Each verification dimension recorded on its own | Draft: proposed                    |
| B. Single `status` enum ("verified")                           | One status for all meanings                     | Draft: rejected (violates BND-005) |
| C. Cross-run evidence reuse                                    | Reuse evidence across executions                | Draft: not permitted in R1/R2      |

## Decision

To be ratified by 2026-12-14 by S12.

## Consequences

To be completed at ratification.

## Compliance checks

To be completed at ratification. Candidate check from T12-004: cross-check with `reuse.int.test.ts`
expectations.

## Revisit triggers

To be completed at ratification.

## Evidence

- No spike dependency.

## Addenda

None.
