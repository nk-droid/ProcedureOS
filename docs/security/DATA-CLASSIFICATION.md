---
title: ProcedureOS Data Classification
owner: S01
handoverTo: S22
handoverBy: 2026-12-11
version: 0
---

# Data classification v0

This document defines how ProcedureOS classifies and handles data (task T01-021, requirement S01-DR-058). Every table, column, object category, event field and log field belongs to exactly one class. The machine-readable classification of every table is in [data-catalog.yaml](data-catalog.yaml), and the threat model that relies on these rules is in [THREAT-MODEL.md](THREAT-MODEL.md).

S01 owns version 0. S22 owns both this document and the catalog from 11 Dec 2026 (S01 design §5.8, S00 architecture §8.12).

## 1. Classes

| Class          | Meaning                                                                     |
| -------------- | --------------------------------------------------------------------------- |
| `RESTRICTED`   | Disclosure causes direct harm or breaks a security control.                 |
| `CONFIDENTIAL` | Tenant business data or personal data that only authorized viewers may see. |
| `INTERNAL`     | Operational metadata with no business content and no direct identifiers.    |
| `PUBLIC`       | Content that is published on purpose.                                       |

When in doubt, choose the stricter class. A value derived from a record keeps that record's class unless the derivation removes the content, for example a hash or a count.

## 2. Handling matrix

The matrix is S01 design §5.8; the sections below apply it to each channel. Validation and discovery participant data (S20) and support bundles (S22) are also `RESTRICTED`, and pseudonymous hashes such as `principalHash` are `INTERNAL`.

<!-- prettier-ignore -->
| Class | Examples | Logging/tracing | AI provider | Export | Storage |
| --- | --- | --- | --- | --- | --- |
| RESTRICTED | Secrets, Atlassian user/system tokens, evidence file contents, source document bodies, AI prompts containing source content, restricted Jira/Confluence content | Never | Only tenant-opted-in extraction inputs (S07) | Only via permission-re-checked dossier of the owning record | Encrypted at rest; minimal retention; tokens never persisted |
| CONFIDENTIAL | accountIds, display names, emails, issue summaries, procedure content, form inputs, audit payloads, context facts | Hashed identifiers only (accountId → salted SHA-256, section 3); no values | Only within extraction boundary | Permission-filtered | Encrypted at rest (platform) |
| INTERNAL | ULIDs, states, revisions, hashes, error codes, metric values, module keys | Yes (allow-listed fields) | No need | Yes (admin) | Standard |
| PUBLIC | App version, public docs, glossary | Yes | n/a | Yes | Standard |

### 2.1 Logs, traces and metrics

- The S02 logger writes only allow-listed fields (S02 design §8.1). Raw accountIds, emails, display names, tokens and payloads never appear in logs, spans or metric labels (S02-DR-121).
- Metric labels are `INTERNAL` values with bounded cardinality. Never use an ID as a label.
- Error messages and `fieldErrors` carry codes and field paths, never submitted values.
- Rejected commands are audited without restricted payloads (INV-15). Audit events never contain a `RESTRICTED` column (S02-DR-077).

### 2.2 Domain events and jobs

- Event payloads (`data`) carry IDs, revisions, hashes and enums only, never document bodies or `RESTRICTED` content (S00 §11).
- Job payloads carry IDs and references only. A worker loads content inside its own tenant-scoped transaction.

### 2.3 AI provider

- AI calls are allowed only when the tenant has opted in, and only through the S07 extraction boundary, which applies data minimization and redaction before any provider call.
- No `INTERNAL` or `CONFIDENTIAL` operational table is a model input. Every column that the catalog lists has `aiAllowed: false`.
- Model output is never authoritative (INV-12) and is stored as a draft or suggestion.

### 2.4 Export, dossiers and support

- Dossiers and agent responses re-check the viewer's access to every record and never disclose the existence of records the viewer cannot see (INV-11).
- Tenant exports (R2) need `tenant.admin` and approval by a second admin (two-person rule), and ops commands accept only `USER` principals, so agents cannot start them.
- Support bundles are redacted and short-lived, and the bundle itself is `RESTRICTED`.

### 2.5 Storage, encryption and retention

- PostgreSQL and object storage are encrypted at rest. Evidence files use tenant-prefixed keys with SSE-KMS and short-lived presigned URLs, which are never stored or logged.
- `RESTRICTED` form fields are envelope-encrypted with a KMS data key (S11 `step_inputs.restricted_payload`). The general field cipher (`FieldCipher` / `KeyService`) arrives in R2.
- Secrets live only in the cloud secret manager; Forge environment variables hold only the control-plane base URL and public configuration (S00 §17). Nothing secret is committed or shipped to the frontend.
- Retention follows tenant retention policies and legal holds (S22). Local, dev and staging environments hold synthetic data only.

## 3. Identifier hashing rule

Atlassian accountIds are `CONFIDENTIAL`. Wherever a principal must be identified in telemetry, use the keyed hash instead of the raw ID:

```text
principalHash = HMAC-SHA256(salt, accountId), truncated as specified in S02-DR-121 ([0..16])
```

- `salt` is a per-environment secret held in the cloud secret manager. It is never committed, logged or shared across environments. Rotating it breaks hash continuity, so S22 must approve each rotation.
- This is the "accountId → salted SHA-256" rule of S01 design §5.8. S02-DR-121 makes it concrete as a keyed HMAC rather than a plain `sha256(salt + accountId)`, which is the standard construction for a hash with a secret key.
- The log field is `principalHash` (S02 logger allow-list). S01 spike logs that say `accountIdHash` and S22 text that says `principalRef` mean the same value.
- Display names and emails are never hashed into logs. Emails are never stored at all.
- Analytics and validation data use a separate per-tenant pseudonym from the `Pseudonymizer` port (S02, key custody S22), so hashes from different tenants cannot be joined.

## 4. How to classify a new table

1. Add an entry to [data-catalog.yaml](data-catalog.yaml) in the same pull request as the migration that creates the table. The entry must include `table`, `schema` (`kernel` for S02 kernel tables, otherwise `public`), `owner`, `classification`, `mutability` (`M`, `I` or `A`, as in S00 §12) and `tenantScoped`.
2. Set the table `classification` to the class of the most sensitive data that the table normally holds:
   - `RESTRICTED` if it stores secrets, tokens, source bodies, evidence file contents, restricted Atlassian content or participant data.
   - `CONFIDENTIAL` if it stores accountIds, display names, Atlassian content excerpts, procedure content, form inputs, audit payloads or context facts.
   - `INTERNAL` if it stores only IDs, states, revisions, hashes, codes, counts, configuration keys or metric values.
   - `PUBLIC` only for content that is intentionally published.
3. List columns. For S02 kernel tables, list every column. For other tables, list every column that is stricter than the table class or holds personal data; unlisted columns take the table class. For each column, set:
   - `personalData`: `true` if the column holds or can hold an accountId, a name or other data about a person, even when pseudonymous.
   - `loggable`: `true` only for non-personal `INTERNAL` or `PUBLIC` columns that are also on the S02 logger allow-list.
   - `aiAllowed`: `true` only for source content that S07 sends to the AI provider under tenant opt-in. Operational tables are always `false`.
   - `exportable`: `true` if the column belongs in a dossier or tenant export. Transient plumbing such as idempotency, outbox, inbound and dead-letter rows is `false`.
4. Record non-obvious decisions as YAML comments next to the entry, such as nullable `tenant_id`, row-level `RESTRICTED` values or a release that is not R1.
5. If the table is global (`tenantScoped: false`), cite the S00 §19.6 exception that allows it; otherwise the table needs `tenant_id` and RLS.
6. Ask S22 (catalog owner from 11 Dec) to review. The planned test `tools/dev/test/data-catalog.test.ts` (S01-AC-025) will fail when a table from S00 §12 is missing from the catalog.

## 5. Open items for S22

- DC-01: S22 design §6.3 uses different class semantics. It treats evidence and clause text as `CONFIDENTIAL` and reserves `RESTRICTED` for secrets, tokens, FITs and presigned URLs, while S01 design §5.8 puts source bodies and evidence file contents in `RESTRICTED`. This v0 follows S01 design §5.8.
- DC-02: S03 design treats accountIds as `INTERNAL` (pseudonymous), while S01 design §5.8 makes them `CONFIDENTIAL`. This v0 uses `CONFIDENTIAL`.
- DC-03: S02 design §3.10 marks `outbox_events.correlation_id` as `CONFIDENTIAL`, although correlation IDs are on the log allow-list. The catalog follows S02 and flags the conflict.
- DC-04: The hash field has three names (`principalHash`, `accountIdHash`, `principalRef`) and two key names (environment salt, `logPepper`). Section 3 picks `principalHash` with a per-environment salt.
- DC-05: Field-level encryption for `RESTRICTED` values is specified three ways: S11 envelope encryption, S12 KMS data keys and the R2 S22 `FieldCipher`. One mechanism should be chosen.
