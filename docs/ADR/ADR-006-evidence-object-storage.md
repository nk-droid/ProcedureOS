---
id: ADR-006
title: Evidence object storage and retention
status: Proposed
owner: S12
deciders: [architecture-owner, S12, S22, S01]
ratifyBy: 2026-12-13
date: 2026-12-10
decisions: [D-09]
spikes: [SPK-01]
---

# ADR-006 — Evidence object storage and retention

`Proposed` stub created by S01 (T01-015). S12 completes it from the draft decision content in
`plans/specs/12-evidence-audit/design.md` §10.1 and ratifies it through `README.md` (task T12-003).

## Context

Evidence spans structured values, Atlassian references and occasional new files. Copying Atlassian
content multiplies sensitive data and breaks permission semantics (NFR-SEC-011, CDR-014), files must
be integrity-checked (EVD-008), and retention must follow policy (EVD-010). D-09 proposes
referencing Atlassian objects by default, uploading only new artifacts to S3-compatible storage with
per-tenant prefixes, SSE-KMS, short-TTL presigned URLs and type/size scanning, and storing only
metadata plus hash in the database. Direct browser upload depends on Custom UI egress and payload
limits [VERIFY: SPK-01]; otherwise uploads are proxied.

## Decision drivers

Requirements in scope (T12-003): EVD-008, EVD-009, EVD-010 (design intent), NFR-SEC-011, D-09. S12
ranks the drivers in the ratification PR.

## Options considered

| Option                                                          | Description                                           | Assessment                                                            |
| --------------------------------------------------------------- | ----------------------------------------------------- | --------------------------------------------------------------------- |
| A. References by default; object storage only for new artifacts | Metadata + hash in DB, bytes in S3-compatible storage | Draft: proposed (D-09)                                                |
| B. Database `bytea`                                             | File bytes in PostgreSQL                              | Draft: rejected (bloat, backup cost)                                  |
| C. Forge storage                                                | Platform storage for files                            | Draft: rejected (limits)                                              |
| D. Copy Atlassian content                                       | Snapshot attachments and pages                        | Draft: rejected (NFR-SEC-011)                                         |
| E. Jira attachments as the sole store                           | Evidence lives on issues                              | Draft: rejected (write scopes; couples evidence to issue permissions) |
| F. Customer-provided bucket                                     | `BlobStore` adapter to tenant storage                 | Draft: R3 option                                                      |

## Decision

To be ratified by 2026-12-13 by S12.

## Consequences

To be completed at ratification.

## Compliance checks

To be completed at ratification.

## Revisit triggers

To be completed at ratification.

## Evidence

- Required: SPK-01 Q09 (payload limits) and Q14 (egress declaration) in
  `spikes/SPK-01-forge-remote.md` to choose presigned PUT versus proxied upload (currently `OPEN`).
- S22 review of KMS and bucket policy (T12-003).

## Addenda

None.
