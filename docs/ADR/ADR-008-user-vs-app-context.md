---
id: ADR-008
title: User-context vs app-context Atlassian calls
status: Proposed
owner: S03
deciders: [architecture-owner, S03, S15, S05]
ratifyBy: 2026-12-11
date: 2026-12-10
decisions: [D-10]
spikes: [SPK-01, SPK-03]
---

# ADR-008 — User-context vs app-context Atlassian calls

`Proposed` stub created by S01 (T01-015). S03 completes it from the draft decision content in
`plans/specs/03-tenancy-identity-authorization/design.md` §10.1 and ratifies it through `README.md`
(task T03-002). S15 supplies the gateway evidence (T15-035).

## Context

IAM-008, CDR-015 and S00 §7.4 require one policy point that decides whether an Atlassian call runs
as the user or as the app. D-10 proposes that all Atlassian API access goes through
`packages/atlassian-gateway`, with two transports under identical principal policy: the
Forge-function transport (`@forge/api` `asUser()` / `asApp()`) and the Forge Remote token transport,
which relies on user and system tokens being supplied to the remote [VERIFY: SPK-01]. App context
can read data the invoking user cannot, so the ADR must fix where app context is allowed and how its
results are re-authorized for the viewer (D-11, ADR-011). The Jira and Confluence endpoint behavior
behind each operation class is verified by SPK-03 [VERIFY: SPK-03].

## Decision drivers

Requirements in scope (T03-002): IAM-008, CDR-015, S03-DR-067 to S03-DR-069. S03 ranks the drivers
in the ratification PR.

## Options considered

| Option                                                          | Description                                                                   | Assessment                                                       |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| A. Gateway with explicit operation class and `PRINCIPAL_POLICY` | S03 owns the policy table; the gateway asserts it before choosing a transport | Draft: proposed                                                  |
| B. Fall back to app context when no user token is available     | Keeps interactive reads working without a token                               | Draft: rejected (the operation fails instead of widening access) |
| C. Modules call `@forge/api` directly                           | No central policy point                                                       | Draft: rejected (D-10; one policy point)                         |

## Decision

To be ratified by 2026-12-11 by S03.

## Consequences

To be completed at ratification.

## Compliance checks

To be completed at ratification. Candidate check from the draft: gateway tests prove app-context
rejection where S00 §7.4 forbids it (IF-10 DoD).

## Revisit triggers

To be completed at ratification.

## Evidence

- Required: SPK-01 Q06 (user/system token forwarding to the remote) in
  `spikes/SPK-01-forge-remote.md` (currently `OPEN`).
- Required: `spikes/SPK-03-jira-confluence-apis-events.md` (currently `PLANNED`, all `OPEN`).
- S15 gateway tests (T15-035).

## Addenda

None.
