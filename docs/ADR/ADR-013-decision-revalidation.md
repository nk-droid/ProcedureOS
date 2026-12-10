---
id: ADR-013
title: Decision revalidation, obligation revisions, external consistency limits
status: Proposed
owner: S10
deciders: [architecture-owner, S10, S05, S11, S13, S14]
ratifyBy: 2026-12-13
date: 2026-12-10
decisions: [D-22]
spikes: []
---

# ADR-013 — Decision revalidation, obligation revisions, external consistency limits

`Proposed` stub created by S01 (T01-015). S10 completes it from the draft decision content in
`plans/specs/10-execution-runtime/design.md` §10 ("ADR-013") and ratifies it through `README.md`
(task T10-009).

## Context

CDR-011, CDR-012 and CDR-021 require that a decision is revalidated against fresh context before a
controlled action, that activated obligations persist, and that ProcedureOS is honest about
consistency limits with external systems it cannot lock. S10-DR-060 to S10-DR-067 specify
checkpoints, monotonic decision and obligation revisions, rejection precedence, and a checkpoint
transaction that commits independently of the controlled command. D-22 (UTC everywhere, `Clock`
port, `evaluationTime` from the trusted runtime clock and reused on replay) is ratified here. Note:
the D-22 row in S00 architecture.md §4 says ratify by 12 Dec, while S00 requirements.md §8 gives 13
Dec for ADR-013; the ADR date is used here.

## Decision drivers

Requirements in scope (T10-009): CDR-011, CDR-012, CDR-021, S10-DR-060 to S10-DR-067. S10 ranks the
drivers in the ratification PR.

## Options considered

| Option                                                           | Description                                          | Assessment                                                                                   |
| ---------------------------------------------------------------- | ---------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| A. Checkpoint transaction separate from the controlled command   | Revalidation commits even if the command is rejected | Draft: proposed                                                                              |
| B. Single transaction for checkpoint and command                 | Simpler rollback                                     | Draft: rejected (rejection would roll back new revisions and lose the ACC-019 audit)         |
| C. Sticky obligations with `activation_state`                    | Status preserved across decisions                    | Draft: proposed                                                                              |
| D. Recompute the obligation set per decision                     | Stateless obligations                                | Draft: rejected (violates CDR-012)                                                           |
| E. Approval reuse only with identical supporting facts and scope | Reuse policy from the IR                             | Draft: proposed; "always invalidate" (noisy) and "always reuse" (violates SRS §9.2) rejected |

## Decision

To be ratified by 2026-12-13 by S10.

## Consequences

To be completed at ratification.

## Compliance checks

To be completed at ratification.

## Revisit triggers

To be completed at ratification.

## Evidence

- No spike dependency. Evidence is S10-AC-013 (ACC-019) and the reference-package reuse policy
  (T10-009 acceptance criteria).

## Addenda

None.
