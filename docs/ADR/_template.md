---
id: ADR-000
title: Short decision title
status: Proposed # one of Proposed | Accepted | Amended | Superseded | Rejected | Deprecated
owner: S00
deciders: [architecture-owner, S00]
ratifyBy: 2026-12-31
date: 2026-12-10
decisions: []
spikes: []
---

# ADR-000 — Short decision title

<!--
How to use this template (remove this comment block in the generated ADR):

- Create a new ADR with `pnpm gen:adr "<title>"`. The generator copies this file to
  `docs/ADR/ADR-<nnn>-<kebab-slug>.md`; do not copy it by hand.
- Front matter keys are fixed (S01-DR-050, schema `tools/dev/schemas/adr.schema.json`):
  - `id`: `ADR-<nnn>`, three digits, must match the file name.
  - `title`: same text as the H1 after the em dash.
  - `status`: `Proposed` for every new ADR. Status changes follow `docs/ADR/README.md`.
  - `owner`: the owning spec (`S<nn>`), from S00 requirements.md §8.
  - `deciders`: `architecture-owner` plus the spec leads who must approve.
  - `ratifyBy`: ISO date (`YYYY-MM-DD`) from S00 requirements.md §8.
  - `date`: ISO date of the last status change.
  - `decisions`: `D-nn` IDs from the S00 decision register (`[]` if none).
  - `spikes`: `SPK-nn` IDs whose reports this ADR depends on (`[]` if none).
  - `supersedes` / `supersededBy`: optional `ADR-<nnn>`; omit when unused.
- Mark every unconfirmed platform fact with the exact flag form `[VERIFY: SPK-nn]` using the
  real spike number, so `pnpm verify-flags` can track it.
- Keep every section heading below, even if its content is "None".
-->

## Context

What forces are at play: requirements (SRS IDs, `Sxx-DR-nnn`), constraints, the S00 decision(s)
being ratified, and what is still unverified.

## Decision drivers

1. Driver one (most important first).
2. Driver two.

## Options considered

| Option         | Description | Assessment                   |
| -------------- | ----------- | ---------------------------- |
| A. Option name | What it is  | Why it is chosen or rejected |
| B. Option name | What it is  | Why it is chosen or rejected |

## Decision

The decision in one or two paragraphs, stated so that a reviewer can check compliance. For a
`Proposed` ADR: "To be ratified by `<ratifyBy>` by `<owner>`."

## Consequences

- (+) Positive consequence.
- (−) Negative consequence and its mitigation.

## Compliance checks

- Executable check (lint rule, test suite, CI job) that proves the decision is followed.

## Revisit triggers

- Observable condition that reopens this decision.

## Evidence

- Spike report anchors (`spikes/SPK-nn-<slug>.md#qnn--…`), test runs, measurements.

## Addenda

None.
