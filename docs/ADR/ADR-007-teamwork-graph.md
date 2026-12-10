---
id: ADR-007
title: Teamwork Graph query strategy and connector mapping
status: Proposed
owner: S05
deciders: [architecture-owner, S05, S15, S10, S23]
ratifyBy: 2026-12-12
date: 2026-12-10
decisions: [D-12]
spikes: [SPK-02]
---

# ADR-007 — Teamwork Graph query strategy and connector mapping

`Proposed` stub created by S01 (T01-015). S05 completes it from the draft decision content in
`plans/specs/05-context-engine/design.md` §10 ("ADR-007") and ratifies it through `README.md` (task
T05-002). S15 owns the R3 connector addendum (see Addenda).

## Context

Teamwork Graph is a Forge Preview capability: raw Cypher is unavailable, missing scopes can silently
omit data, and the frontend call runs as the current user (SRS §2.4). D-12 proposes that Graph is
discovery only: registered curated or persisted queries produce candidates that must be verified by
authoritative direct reads, and Graph results can never establish a negative fact or coverage. Gate
G requires one live retrieval that causally changes an obligation, so this ADR depends on SPK-02
finding a supported query for Jira issue relationships and a usable call path [VERIFY: SPK-02].

## Decision drivers

Requirements in scope (T05-002): INT-004, CTX-004, CDR-003, D-12. S05 ranks the drivers in the
ratification PR.

## Options considered

| Option                                                  | Description                                                            | Assessment                                                                              |
| ------------------------------------------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| A. Registered curated/persisted queries, discovery only | Candidates verified by authoritative reads; per-fact Graph attribution | Draft: proposed (D-12)                                                                  |
| B. Graph results as authoritative coverage              | Treat empty results as negative facts                                  | Draft: rejected (silent omission; SRS §8.5)                                             |
| C. App principal for Graph calls                        | Server-side calls as the app                                           | Draft: rejected (D-11; app credentials never widen visibility)                          |
| D. Call path `BACKEND_AS_USER` vs `FRONTEND_BRIDGE`     | Server-side user context vs Custom UI `requestTeamworkGraph`           | Draft: chosen with SPK-02 evidence; default `FRONTEND_BRIDGE` if SPK-02 is inconclusive |

## Decision

To be ratified by 2026-12-12 by S05.

## Consequences

To be completed at ratification.

## Compliance checks

To be completed at ratification. T05-002 requires the ADR to state that Graph never establishes
coverage or negatives and that direct-source fallback is never counted as Graph evidence.

## Revisit triggers

To be completed at ratification. T05-002 edge case: if SPK-02 is inconclusive by 12 Dec, accept with
the `FRONTEND_BRIDGE` default and re-decide on 15 Dec.

## Evidence

- Required: `spikes/SPK-02-teamwork-graph.md` (currently `PLANNED`, all `OPEN`).

## Addenda

### Connector addendum (R3) — not started

Owner S15 (T15-035 draft, T15-061 decision). Graph connector object types, relationships and SDK
limits are platform constraint PC-3 in `spikes/platform-constraints.md`.
