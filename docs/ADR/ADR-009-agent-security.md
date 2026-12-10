---
id: ADR-009
title: Rovo action/skill and MCP security model
status: Proposed
owner: S16
deciders: [architecture-owner, S16, S03, S05, S07, PM]
ratifyBy: 2026-12-15
date: 2026-12-10
decisions: [D-13]
spikes: [SPK-05, SPK-01]
---

# ADR-009 — Rovo action/skill and MCP security model

`Proposed` stub created by S01 (T01-015). S16 completes it from the draft decision content in
`plans/specs/16-rovo-mcp/design.md` §10 ("ADR-009") and ratifies it through `README.md` (task
T16-002).

## Context

Rovo and MCP let an LLM choose operations on a user's behalf, while ProcedureOS governs controlled
work in which an agent must never approve, waive, publish, migrate, qualify or release holds
(ROV-004, MCP-004, INV-04). D-13 proposes a single agent gateway that maps tools to the same command
and query handlers as the UI, with tool classes `READ`, `DRAFT`, `NOTIFY` and `CONTROLLED`;
`CONTROLLED` tools are not exposed to agents in R1/R2, and drafts bind source revisions and are
revalidated on submission. Rovo module schemas, `app.rovo` metadata, FIT claims for agent
invocations and `rovo:mcp` availability are Preview behaviors verified by SPK-05 with SPK-01
[VERIFY: SPK-05, SPK-01].

## Decision drivers

Requirements in scope (T16-002): ROV-003, ROV-004, ROV-011, ROV-012, MCP-003, MCP-004, NFR-SEC-009.
S16 ranks the drivers in the ratification PR.

## Options considered

| Option                                                     | Description                                     | Assessment                                                                                         |
| ---------------------------------------------------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| A. Two generic endpoints + catalog bindings to UI handlers | One agent gateway; same authorization as the UI | Draft: proposed                                                                                    |
| B. Per-tool REST endpoints                                 | Separate endpoint per agent tool                | Draft: rejected (duplicated authorization)                                                         |
| C. Direct database reads for agent tools                   | Bypass command/query handlers                   | Draft: rejected (violates ROV-003)                                                                 |
| D. Expose a `CONTROLLED` tool that always fails            | Signal refusal through a tool                   | Draft: rejected (violates D-13 "not exposed"); explicit READ refusal tool with a deep link instead |

## Decision

To be ratified by 2026-12-15 by S16.

## Consequences

To be completed at ratification.

## Compliance checks

To be completed at ratification. Candidate check from the draft: the build fails if a `CONTROLLED`
tool is registered.

## Revisit triggers

To be completed at ratification. Draft: controlled-action handoff drafts may be evaluated in R3 only
through an amendment of this ADR (S16-DR-103, T16-061).

## Evidence

- Required: `spikes/SPK-05-rovo-mcp.md` (currently `PLANNED`, all `OPEN`).
- Required: SPK-01 Q02 (Rovo action → remote with FIT) in `spikes/SPK-01-forge-remote.md`.
- Draft evidence list: manifest snippet that deploys, `forge lint` output with `app.rovo`, redacted
  FIT claim dump for a Rovo invocation, ROV-013 suite report, LIVE ACC-012 transcript.

## Addenda

None.
