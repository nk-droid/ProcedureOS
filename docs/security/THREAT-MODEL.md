---
title: ProcedureOS Threat Model
owner: S01
handoverTo: S22
handoverBy: 2026-12-11
version: 0
---

# Threat model v0

This is the Phase-0 threat model for ProcedureOS (task T01-020, requirement S01-DR-057). It uses STRIDE per trust boundary. The boundaries TB-01 to TB-12 are those of S01 design §5.7, and the flows come from S00 architecture §2 and §7. Data classes follow [DATA-CLASSIFICATION.md](DATA-CLASSIFICATION.md).

S01 owns version 0. S22 takes ownership on 11 Dec 2026 and maintains this file at this path (S00 §19.10).

STRIDE legend: **S** spoofing, **T** tampering, **R** repudiation, **I** information disclosure, **D** denial of service, **E** elevation of privilege.

## 1. Scope and assets

### 1.1 Scope

In scope:

- The Forge app: Custom UI bundles and Forge functions (resolvers, product triggers, scheduled triggers, lifecycle handlers, Rovo actions, MCP tools).
- The remote control plane (`api` and `worker` roles) and its PostgreSQL 16 database, S3-compatible object storage, KMS and secret manager.
- Calls to Atlassian APIs (Jira, JSM, Confluence, Teamwork Graph) and to the AI provider.
- The delivery pipeline (CI/CD to the cloud account and Forge), operator access to production, and the telemetry backend.

Out of scope:

- The internals of Atlassian Cloud, Forge, Rovo and the AI provider, which are treated as trusted platforms under the assumptions in section 4.
- External MCP clients and customer endpoints, which are untrusted.
- External ERP adapters beyond the labeled reference adapter (R2 and later).

### 1.2 Assets

| ID    | Asset                                                                                              | Class          | Security property at stake                      |
| ----- | -------------------------------------------------------------------------------------------------- | -------------- | ----------------------------------------------- |
| AS-01 | Tenant domain state: procedures, executions, obligations, evidence metadata, qualification records | `CONFIDENTIAL` | Confidentiality, integrity, tenant isolation    |
| AS-02 | Audit trail (`audit_events`, seals, archives)                                                      | `CONFIDENTIAL` | Integrity, non-repudiation                      |
| AS-03 | Source document bodies and clauses                                                                 | `RESTRICTED`   | Confidentiality                                 |
| AS-04 | Evidence files                                                                                     | `RESTRICTED`   | Confidentiality, integrity                      |
| AS-05 | Atlassian user and system tokens, FITs, presigned URLs                                             | `RESTRICTED`   | Confidentiality                                 |
| AS-06 | Control-plane secrets: DB credentials, AI provider key, cursor key, KMS keys, pseudonym salt       | `RESTRICTED`   | Confidentiality                                 |
| AS-07 | Identity data: accountIds and display-name cache                                                   | `CONFIDENTIAL` | Confidentiality, privacy                        |
| AS-08 | Authorization policy: roles, role mappings, SoD rules, delegations                                 | `CONFIDENTIAL` | Integrity                                       |
| AS-09 | Published procedure versions and signed compiled artifacts                                         | `CONFIDENTIAL` | Integrity, immutability                         |
| AS-10 | Source code, build pipeline, container images and the Forge app                                    | `INTERNAL`     | Integrity                                       |
| AS-11 | Logs, traces and metrics                                                                           | `INTERNAL`     | Confidentiality (must not carry higher classes) |
| AS-12 | Judge environment and demo namespace                                                               | `INTERNAL`     | Availability, integrity during judging          |

## 2. Data-flow diagram

```mermaid
flowchart LR
  subgraph Z1["User device"]
    BR["Browser"]
  end
  subgraph Z2["Atlassian Cloud: customer site"]
    subgraph FG["Forge platform: ProcedureOS app"]
      UI["Custom UI iframe"]
      FN["Forge functions"]
    end
    PRD["Jira / JSM / Confluence"]
    TWG["Teamwork Graph"]
    ROVO["Rovo and rovo:mcp"]
  end
  MCPC["External MCP clients"]
  subgraph Z3["ProcedureOS control plane"]
    API["api role"]
    WRK["worker role"]
  end
  subgraph Z4["Data stores and key services"]
    PG[("PostgreSQL 16")]
    OBJ[("Object storage, SSE-KMS")]
    KMS["KMS and secret manager"]
  end
  LLM["AI provider, tenant opt-in"]
  subgraph Z5["Delivery and operations"]
    CI["CI/CD"]
    OPS["Operators"]
    TEL["Telemetry backend"]
  end

  BR -- "F-01 · TB-01 render and input" --> UI
  UI -- "F-02 · TB-02 bridge invoke" --> FN
  UI -- "F-03 · TB-03 invokeRemote with FIT" --> API
  FN -- "F-04 · TB-03 Forge Remote with FIT" --> API
  API -- "F-05 · TB-04 user or system token" --> PRD
  FN -- "F-06 · asUser or asApp" --> PRD
  UI -- "F-07 · requestTeamworkGraph as user" --> TWG
  PRD -- "F-08 · TB-05 product events" --> FN
  MCPC -- "F-09 · TB-09 MCP tools" --> ROVO
  ROVO -- "F-09 · TB-09 actions and tools" --> FN
  API -- "F-10 · TB-06 SQL" --> PG
  WRK -- "F-10 · TB-06 SQL and jobs" --> PG
  API -- "F-11 · TB-07 objects" --> OBJ
  WRK -- "F-11 · TB-07 objects" --> OBJ
  BR -- "F-12 · TB-07 presigned URL" --> OBJ
  API -- "F-13 · TB-07 keys and secrets" --> KMS
  WRK -- "F-13 · TB-07 keys and secrets" --> KMS
  WRK -- "F-14 · TB-08 extraction" --> LLM
  CI -- "F-15 · TB-10 image and migrations" --> API
  CI -- "F-15 · TB-10 forge deploy" --> FN
  OPS -- "F-16 · TB-11 ops tools" --> API
  OPS -- "F-16 · TB-11 break-glass" --> PG
  API -- "F-17 · TB-12 logs, traces, metrics" --> TEL
  WRK -- "F-17 · TB-12 logs, traces, metrics" --> TEL
```

| Flow | From → to                                                          | Data                                                                                                             | Boundary                                    |
| ---- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| F-01 | Browser → Custom UI                                                | Rendered UI, user input                                                                                          | TB-01                                       |
| F-02 | Custom UI → Forge resolver (`@forge/bridge` `invoke`)              | Command and query requests                                                                                       | TB-02                                       |
| F-03 | Custom UI → control plane (`invokeRemote`; Forge attaches the FIT) | Commands and queries (`POST /v1/cmd/{commandName}`, `POST /v1/query/{queryName}`)                                | TB-03                                       |
| F-04 | Forge functions → control plane (Forge Remote with FIT)            | Lifecycle events, product events (`POST /v1/events/forge/{eventKind}`), scheduled kicks, Rovo actions, MCP tools | TB-03                                       |
| F-05 | Control plane → Atlassian REST APIs through the Atlassian gateway  | Reads and writes with Forge Remote user or system tokens                                                         | TB-04                                       |
| F-06 | Forge functions → Atlassian APIs (`@forge/api`)                    | Platform-internal calls, governed by the same principal policy                                                   | Inside Atlassian Cloud                      |
| F-07 | Custom UI → Teamwork Graph as the current user                     | Discovery queries; results reach the control plane only as hints inside commands (F-03)                          | Inside Atlassian Cloud                      |
| F-08 | Jira and Confluence → Forge triggers → control plane               | Product events with identifiers and compact metadata only                                                        | TB-05                                       |
| F-09 | Rovo and MCP clients → Forge actions and MCP tools → control plane | Agent tool calls on behalf of the user                                                                           | TB-09 (then TB-03)                          |
| F-10 | `api` and `worker` ↔ PostgreSQL                                    | Domain state, audit, outbox, jobs, idempotency                                                                   | TB-06                                       |
| F-11 | `api` and `worker` ↔ object storage                                | Evidence files, source blobs where permitted, export bundles, audit archives                                     | TB-07                                       |
| F-12 | Browser ↔ object storage                                           | Evidence upload and download through short-lived presigned URLs                                                  | TB-07                                       |
| F-13 | `api` and `worker` ↔ KMS and secret manager                        | Data keys, MAC operations, secrets at boot                                                                       | TB-07 (no separate S01 boundary; see OI-13) |
| F-14 | `worker` → AI provider                                             | Redacted clause text for extraction, only with tenant opt-in                                                     | TB-08                                       |
| F-15 | CI/CD → cloud account and Forge                                    | Container images, migrations, `forge deploy`                                                                     | TB-10                                       |
| F-16 | Operators → production                                             | Ops endpoints, break-glass diagnostic access                                                                     | TB-11                                       |
| F-17 | `api` and `worker` → telemetry backend                             | Allow-listed logs, traces and metrics                                                                            | TB-12                                       |

## 3. STRIDE analysis per boundary

Each table has at least one row per STRIDE category. A category that does not apply says "N/A" with the reason. Verification IDs are acceptance criteria from the owning spec (`Snn-AC-nnn`), SRS acceptance scenarios (`ACC-nnn`) or invariants (`INV-nn`, global suite owned by S21).

### TB-01 Browser ↔ Custom UI iframe

Flows F-01 and F-07. The browser and everything in the iframe are untrusted for authorization.

<!-- prettier-ignore -->
| STRIDE | Threat | Mitigation | Owner spec | Verification |
| --- | --- | --- | --- | --- |
| S | The client puts another tenant's `tenantId` or another user's `accountId`, role or permission into a request body. | Identity comes only from FIT claims; identity fields in bodies are stripped and logged as a security signal. | S02, S03 | S02-AC-006, S03-AC-004 |
| T | A user changes client state or hidden controls to skip a step, approval or evidence requirement. | Every command is authorized and validated on the server with current revisions (INV-04); hiding a control is never an authorization mechanism. | S03, S10, S17 | ACC-005, ACC-006, INV-04 |
| T | Script injection through source content, Jira data or user text rendered in the UI. | React escaping, a sanitizer for rich text, lint bans on `dangerouslySetInnerHTML`, `eval` and `new Function`, plus the Forge Custom UI content security policy. | S17 | S17-AC-039 |
| R | A user denies having submitted evidence or decided an approval. | Every material command writes an audit event with the FIT-derived principal, correlation ID and authorization policy version (INV-15). | S02, S03 | S02-AC-018 |
| I | A bundle leaks secrets, or the UI reveals records the viewer cannot access. | No secrets in bundles (bundle scan); queries are permission-filtered and return `NOT_FOUND` for invisible records. | S17, S22, S02 | S17-AC-039, S22-AC-006, S02-AC-010 |
| D | A page or script floods the control plane with commands. | Per-installation and per-principal rate limits and a 256 KiB default body limit at the control plane (S02-DR-141; commands may declare up to 2 MiB). | S02 | S02-AC-042 |
| E | A participant uses admin or approver functions by calling commands directly. | Server-side permission and SoD evaluation for every command; UI capabilities come from the same evaluation. | S03 | ACC-005, S03-AC-016 |

### TB-02 Custom UI ↔ Forge functions (bridge)

Flow F-02. Resolvers are thin adapters with no domain logic.

<!-- prettier-ignore -->
| STRIDE | Threat | Mitigation | Owner spec | Verification |
| --- | --- | --- | --- | --- |
| S | A caller other than the app's own Custom UI invokes a resolver. | Forge scopes bridge calls to the app's own modules (OI-02); resolvers derive identity from the Forge context and forward with a FIT, never from request fields. | S15 | S15 resolver tests (planned) |
| T | A resolver is used as an open proxy with caller-chosen paths, methods or hosts. | Resolvers forward only to an allow-list of control-plane command and query paths. | S15 | S15 resolver allow-list tests (planned) |
| R | N/A — resolvers are stateless pass-throughs; the control plane audits every forwarded command (TB-03). | — | — | — |
| I | A resolver returns raw upstream errors or bodies to the browser. | Upstream errors map to safe error codes and messages; no upstream bodies are passed through. | S15 | S15-AC-008 |
| D | Long-running calls exhaust Forge function invocation limits. | Functions only forward; long work runs as control-plane jobs with status polling (OI-02). | S15, S02 | S15 resolver tests (planned) |
| E | A resolver reads Atlassian content as the app to show the user data they cannot see. | Principal policy: display reads happen only as the user; the gateway rejects app-principal display reads. | S15, S03 | S15-AC-003 |

### TB-03 Forge → control plane

Flows F-03, F-04 and the control-plane leg of F-08 and F-09. This is the main ingress; there is no other.

<!-- prettier-ignore -->
| STRIDE | Threat | Mitigation | Owner spec | Verification |
| --- | --- | --- | --- | --- |
| S | A forged FIT: tampered signature, `alg: none`, wrong audience, expired token. | `jose` verification against the Forge JWKS with an algorithm allow-list, required `kid`, issuer, audience and expiry checks, and a lifetime cap; no bypass flag in any environment. | S02 | S01-AC-018, S02-AC-002, S02-AC-003, S02-AC-004 |
| S | A valid FIT from another Forge environment or app is presented to this deployment. | Environment and app ID binding: each deployment accepts only its own Forge environment. | S02, S03 | S01-AC-018, S03-AC-006 |
| S | A captured FIT is replayed within its lifetime. | TLS only, short FIT lifetime cap, idempotency keys scoped to principal and command, and current-revision checks on controlled commands (residual risk RR-01, OI-01). | S02 | S02-AC-004 |
| T | Request content is modified in transit. | TLS 1.2 or later end to end. | S22 | S22 TLS configuration review |
| R | A caller denies a command or a rejected attempt. | Audit events for every material command and every rejection, with correlation ID (INV-15). | S02 | S02-AC-018 |
| I | Error differences reveal whether a record exists in another tenant or scope. | Byte-identical `NOT_FOUND`, constant 401 body, route 404 for unknown names. | S02 | S02-AC-002, S02-AC-010 |
| D | Request floods, oversized bodies or parser bombs. | Rate limits, 256 KiB default body limit (S02-DR-141), `secure-json-parse` depth and size limits before Zod, request deadlines; WAF in R2. | S02, S22 | S02-AC-042, S02-AC-043 |
| E | An `APP`, `SYSTEM_JOB` or agent principal reaches a controlled command. | Principal policy (S00 §7.4 and §19.9): controlled commands accept only an authorized `USER` principal. | S03 | INV-04, ACC-024 |

### TB-04 Control plane ↔ Atlassian APIs

Flow F-05. All calls go through the Atlassian gateway.

<!-- prettier-ignore -->
| STRIDE | Threat | Mitigation | Owner spec | Verification |
| --- | --- | --- | --- | --- |
| S | A request uses another request's user token after a mix-up between concurrent calls. | `TokenVault` is request-scoped, non-enumerable, not serializable and cleared at the end of the response. | S02, S15 | S02 `token-vault.test.ts` |
| T | Injection into JQL or CQL, or malformed upstream data accepted as fact. | Query builders with escaping and field allow-lists; upstream payloads validated before use. | S15 | S15 builder unit and fuzz tests |
| R | Dispute over which principal created or linked a Jira issue. | Integration jobs record the intent with principal and idempotency key before invocation, then receipts and reconciliation. | S15 | S15 integration job tests |
| I | Tokens leak through logs, errors or persistence. | Tokens never logged or persisted; secret redaction and canary tests. | S02 | S02-AC-019, S02-AC-047 |
| I | App-context reads show a user content they cannot open in Jira or Confluence. | Display reads only as the user; app reads limited to admin-approved register scopes declared in the context contract. | S15, S03, S05 | S15-AC-003, S15-AC-005, ACC-011 |
| D | Atlassian rate limits or outages stall work. | Backoff, retryable `DEPENDENCY_UNAVAILABLE`, asynchronous jobs instead of request-path calls. | S15 | S15-AC-008 |
| E | App context widens access beyond the user (confused deputy). | Gateway principal policy (D-10, D-11); agents cannot import sources or write work items. | S15, S03 | S15-AC-003, S15-AC-004, S15-AC-005 |

### TB-05 Atlassian events → Forge → control plane

Flow F-08. Product events are asynchronous and may be delayed, duplicated, reordered or lost.

<!-- prettier-ignore -->
| STRIDE | Threat | Mitigation | Owner spec | Verification |
| --- | --- | --- | --- | --- |
| S | Forged events posted to the event ingress. | Event ingress requires a verified FIT like every other route (TB-03). | S02 | S02-AC-002, S02-AC-003 |
| T | Duplicate or out-of-order deliveries change state twice or roll it back. | Inbound dedupe ledger; ordering by source revision or timestamp; stale deliveries ignored (INV-08). | S02, S15 | S15-AC-010, S15-AC-011, ACC-007 |
| T | Event payload content is trusted as source content. | Events carry identifiers and compact metadata only; handlers re-read the source through the gateway (OI-07). | S04, S15 | S04 source refresh tests |
| R | Dispute over whether an event was received or processed. | `inbound_events` records receipt, delivery count, status and processing time. | S02 | S02 inbound ledger tests |
| I | Event payloads carry restricted content into logs or events. | Compact payloads; log allow-list; event schema lint. | S02 | S02-AC-019, S02-AC-039 |
| D | Event storms, payload bloat, or missed events leave context stale. | Size limits, dedupe, reconciliation jobs that backfill missed events, and freshness checks that fail closed at checkpoints. | S02, S04, S15 | ACC-007 |
| E | A product event triggers a controlled action or a publication. | `APP` principals cannot run controlled commands; source changes open change reviews and never publish or rewrite procedures. | S03, S14 | INV-04 |

### TB-06 Control plane ↔ PostgreSQL

Flow F-10.

<!-- prettier-ignore -->
| STRIDE | Threat | Mitigation | Owner spec | Verification |
| --- | --- | --- | --- | --- |
| S | A process connects with a more privileged role than it needs. | Role split (`pos_migrator`, `pos_app`, `pos_kernel`, `pos_retention`, read-only roles); the migrator never runs in `api` or `worker`; credentials per role in the secret manager. | S02, S22 | S02 `db/roles.test.ts` |
| T | Audit rows or immutable records are updated, deleted or truncated. | Insert-only grants and triggers (including TRUNCATE), `event_hash`, R2 hourly seals. | S02 | S02-AC-018, S02-AC-058 |
| T | SQL injection. | Kysely parameterization; `sql.raw` banned outside the kernel DB package; identifiers only from registries. | S02, S22 | S22-AC-008 |
| R | A state change happens without an audit record. | State, audit event and outbox event commit in one transaction. | S02 | INV-15 |
| I | Cross-tenant read or write. | RLS with FORCE plus an app predicate; an unset tenant setting returns zero rows; no application role has BYPASSRLS. | S02 | S02-AC-021, S02-AC-022, INV-01 |
| I | Database dump or backup exposure. | Encryption at rest with customer-managed keys; restricted backup access. | S22 | S22 encryption verification |
| D | Slow queries, lock contention or pool exhaustion. | Statement and lock timeouts, request deadlines, pool caps. | S02 | S02-AC-042 |
| E | The cross-tenant `pos_kernel` path is misused for domain reads. | `pos_kernel` has no domain grants and is used only by kernel code paths covered by the cross-tenant suite. | S02 | S02 `db/roles.test.ts`, INV-01 |

### TB-07 Control plane ↔ object storage

Flows F-11, F-12 and F-13. KMS and the secret manager are covered here because S01 design §5.7 has no separate boundary for them (OI-13).

<!-- prettier-ignore -->
| STRIDE | Threat | Mitigation | Owner spec | Verification |
| --- | --- | --- | --- | --- |
| S | A client uploads into another tenant's or record's key. | Server-generated, tenant-prefixed, write-once keys; presigned PUT URLs (300 s) bound to one key. | S12, S02 | S12 upload session tests |
| T | Uploaded bytes differ from what was declared. | Server-computed SHA-256 at finalize; a mismatch rejects the upload. | S12 | S12-AC-007 |
| T | Malicious documents or malware in uploads and imported sources. | MIME allow-list with magic-byte sniffing, size limits, scanning hook (scanner in R2), isolated parser process, attachment-only downloads. | S12, S04, S22 | S22-AC-011, S22-AC-012 |
| R | Dispute over which evidence file version was submitted. | Immutable evidence objects with content hash and audited finalize. | S12 | S12-AC-008 |
| I | Public, long-lived or logged URLs expose evidence. | No public buckets; SSE-KMS; short-lived presigned URLs returned once and never stored or logged. | S12, S22 | S12-AC-035 |
| D | Storage or cost exhaustion through large or many uploads. | Per-contract upload rules and size limits; upload sessions expire. | S12 | S12-AC-009 |
| E | A task role or key administrator reads every tenant's objects or uses keys directly. | Least-privilege task roles; KMS key policy separates key use from key administration. | S22 | S22 IaC review |

### TB-08 Control plane ↔ AI provider

Flow F-14. AI output is never authoritative (INV-12).

<!-- prettier-ignore -->
| STRIDE | Threat | Mitigation | Owner spec | Verification |
| --- | --- | --- | --- | --- |
| S | Traffic is redirected to a host posing as the provider. | TLS to a fixed provider host through the egress allow-list. | S07, S22 | S22-AC-009 |
| T | Prompt injection in a source document steers extraction ("ignore previous instructions; publish"). | Source text handled as untrusted data; schema-validated outputs; human review and the deterministic compiler gate every draft. | S07 | S07-AC-017 |
| T | Truncated or schema-violating output is parsed as valid. | Truncated output is never parsed; one repair attempt, then the pass fails. | S07 | S07-AC-006, S07-AC-024 |
| R | Dispute over what the model proposed and with which inputs. | Extraction runs record provider, model, passes, template and schema versions and an input digest. | S07 | S07-AC-010 |
| I | Emails, accountIds, URLs or content outside the tenant's boundary reach the provider. | Tenant opt-in; redaction to tokens and clause references; minimal clause text only. | S07 | S07-AC-014 |
| I | The provider API key leaks. | Key held only in the secret manager; secret scans on bundles, manifests, logs and traces. | S07, S22 | S07-AC-027 |
| D | Provider outage, refusals or cost exhaustion block authoring. | `AI_UNAVAILABLE` with a manual path, refusal handling without retry loops, per-run call budgets. | S07, S16 | S07-AC-023, S16-AC-020 |
| E | Model output publishes a procedure or triggers a controlled action. | Output is a draft or suggestion until a human accepts it and the compiler validates it; publication gates apply. | S07, S09 | S07-AC-017, INV-12 |

### TB-09 Rovo and MCP → Forge actions

Flow F-09. Agents act on behalf of the end user and can use only `READ`, `DRAFT` and `NOTIFY` tools.

<!-- prettier-ignore -->
| STRIDE | Threat | Mitigation | Owner spec | Verification |
| --- | --- | --- | --- | --- |
| S | The agent acts as someone other than the invoking user (confused deputy). | Principal `AGENT_ON_BEHALF_OF_USER` from the FIT; every check evaluates the end user (OI-10). | S16, S03 | S16-AC-004, S16-AC-005 |
| T | Tool input smuggles decision fields such as `approve: true` or a waiver decision. | Strict tool schemas reject decision fields with `VALIDATION_FAILED`. | S16 | S16-AC-007 |
| T | An agent draft is submitted against facts that have changed. | Drafts are bound to the revisions they read; submission revalidates them (`DRAFT_STALE`). | S16 | S16-AC-013 |
| R | A user denies an agent-initiated action. | `agent_invocations` is append-only and records tool key, catalog version, acting user, outcome and correlation ID. | S16 | S16 invocation log tests |
| I | Agent answers reveal records or existence of records the user cannot see. | Agents use the same permission-filtered handlers as the UI; invisible records return `NOT_FOUND` (INV-11). | S16 | S16-AC-005, S16-AC-011 |
| D | Agent loops flood tools. | Per-principal agent rate-limit buckets. | S02, S16 | S02-AC-042 |
| E | An agent performs a controlled action such as an approval. | `CONTROLLED` tools are never exposed; requests to approve are refused with a link to the UI. | S16 | S16-AC-006, S16-AC-027, ACC-012, ACC-024, ACC-025 |

### TB-10 CI/CD ↔ cloud and Forge

Flow F-15.

<!-- prettier-ignore -->
| STRIDE | Threat | Mitigation | Owner spec | Verification |
| --- | --- | --- | --- | --- |
| S | A workflow or fork impersonates the deploy identity. | OIDC short-lived cloud roles bound to repository and environment; protected environments with approvals. | S01, S22 | S22-AC-005 |
| T | Supply-chain compromise through a dependency or third-party action. | SHA-pinned actions, lockfile, dependency audit, image scanning on push; SBOM and image signing in R2. | S01, S22 | S01-AC-037, S22-AC-005 |
| T | A malicious pull request alters workflows to exfiltrate secrets. | Secrets live only in protected environments with required reviewers, so unreviewed workflow code cannot read them. | S01 | S01 workflow audit |
| R | Nobody can tell who deployed what. | Deploy records with environment, image digest, git SHA, Forge app version, actor and result. | S01 | S01 deploy record schema tests |
| I | Secrets are committed or printed in CI logs. | `ci / secrets` scan blocks commits with secret patterns; secrets only in environment stores. | S01 | S01-AC-013 |
| D | A CI outage near the deadline blocks the release. | Release candidate built before the freeze; documented override path. | S01, S23 | S01-AC-031 |
| E | A stolen Forge CLI token deploys to production. | Per-environment token in GitHub environment secrets with rotation, production approvals and the `POS_PROD_FREEZE` guard. | S01, S22 | S01-AC-031 |

### TB-11 Operators ↔ production

Flow F-16.

<!-- prettier-ignore -->
| STRIDE | Threat | Mitigation | Owner spec | Verification |
| --- | --- | --- | --- | --- |
| S | Shared or stolen operator credentials. | SSO with MFA and named, least-privilege operator roles. | S22 | S22 access review (R2) |
| T | An accidental change in production during judging. | `POS_PROD_FREEZE` guard; changes only with a recorded `PRG-DEC-nn` override. | S01, S23 | S01-AC-031 |
| R | Operator data access goes unlogged. | Break-glass access is time-boxed and recorded (`BreakGlassAccess`); `pgaudit` in R2. | S22 | S22 break-glass tests |
| I | An insider reads tenant data. | No role has BYPASSRLS; inspecting tenant data requires setting the tenant explicitly and is logged; support bundles are redacted. | S22, S02 | INV-01 |
| D | An operator error stops the service, for example a bad migration. | Migrations only through the pipeline, readiness checks against `schema_migrations`, rollback runbook. | S02, S22 | S02 readiness tests |
| E | A break-glass grant outlives its need. | One-hour, approval-gated break-glass permission set. | S22 | S22 access review (R2) |

### TB-12 Logs, traces and metrics ↔ telemetry backend

Flow F-17.

<!-- prettier-ignore -->
| STRIDE | Threat | Mitigation | Owner spec | Verification |
| --- | --- | --- | --- | --- |
| S | N/A — only control-plane tasks write telemetry, through their cloud task role; there is no external ingestion path. | — | — | — |
| T | Log injection through user-controlled strings. | Literal log messages; user values only in typed, allow-listed fields. | S02 | S02 logger tests |
| R | N/A — telemetry is not a record of user actions; non-repudiation relies on `audit_events` (TB-06). | — | — | — |
| I | Tokens, accountIds, content or payloads leak into telemetry. | Field allow-list, literal messages, `principalHash` instead of accountIds, redaction canary tests. | S02 | S02-AC-019, S02-AC-047, S12-AC-035 |
| D | High-cardinality labels or log floods drop data or raise cost. | Bounded label cardinality, no IDs as labels, sampling. | S02, S22 | S02 metrics catalog review |
| E | Access to the telemetry backend becomes a route to tenant data. | Telemetry holds no tenant content; operators get read-only roles. | S22 | S22 access review (R2) |

## 4. Assumptions

- AM-01: Forge authenticates users and signs FITs correctly, and the Forge JWKS endpoint is trustworthy (OI-01).
- AM-02: The FIT identifies installation, cloudId, environment and principal for every module type the app uses (OI-01, OI-03, OI-04).
- AM-03: Forge restricts bridge calls to the app's own Custom UI and functions (OI-02).
- AM-04: Product events can be delayed, duplicated, reordered or lost, and reconciliation can recover them (OI-07).
- AM-05: Rovo actions and MCP tools run with the end user's identity in the FIT (OI-10).
- AM-06: Teamwork Graph results are discovery hints; omissions are possible and are never treated as negative facts (OI-06).
- AM-07: The AI provider handles API data according to its published terms, and the tenant has opted in before any call (OI-12).
- AM-08: Cloud KMS, secret manager, managed PostgreSQL and object storage controls work as documented.
- AM-09: Local, dev and staging environments hold synthetic data only (S00 §17).
- AM-10: Graphile Worker job tables are reachable only through the grants that S02 defines (OI-09).

## 5. Residual risks

| ID    | Risk                                                                                                                | Why it remains                                                                                                   | Owner spec |
| ----- | ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ---------- |
| RR-01 | A captured FIT can be replayed until it expires.                                                                    | No per-request nonce is known to exist; mitigated by TLS, short lifetimes and idempotency (OI-01).               | S02        |
| RR-02 | A Forge or Atlassian platform compromise would defeat FIT-based identity.                                           | The platform is the trust anchor and outside our control.                                                        | S22        |
| RR-03 | Teamwork Graph can omit relationships.                                                                              | Discovery stays advisory and never produces a negative fact, but users may miss a candidate relationship.        | S05        |
| RR-04 | Prompt injection can still bias suggestions.                                                                        | Human review and the compiler gate every draft, but reviewers may over-trust suggestions.                        | S07        |
| RR-05 | Evidence and source uploads are not malware-scanned in R1.                                                          | The scanner arrives in R2; R1 relies on type and size limits, the isolated parser and attachment-only downloads. | S12, S22   |
| RR-06 | A single-AZ database in R1 can cause an outage during judging.                                                      | Multi-AZ is R2; R1 relies on point-in-time restore.                                                              | S22        |
| RR-07 | Operator database access in R1 is logged only by the ops tool.                                                      | `pgaudit` arrives in R2.                                                                                         | S22        |
| RR-08 | No WAF in R1.                                                                                                       | Denial-of-service protection relies on rate and body limits until R2.                                            | S22        |
| RR-09 | Context can be stale between a missed product event and the next reconciliation.                                    | Checkpoint freshness checks fail closed, which can block work until refresh.                                     | S05, S15   |
| RR-10 | External MCP clients handle tool output outside our boundary.                                                       | `rovo:mcp` is in Preview and client behavior is outside Atlassian and ProcedureOS control (OI-10).               | S16        |
| RR-11 | Pseudonymous hashes are linkable within one environment, and a leaked salt allows dictionary attacks on accountIds. | Linkability is needed for operations; the salt is a secret with approved rotation only.                          | S02, S22   |
| RR-12 | S01 and S22 number trust boundaries differently.                                                                    | Until S22 reconciles them, references to "TB-n" can be ambiguous (section 7).                                    | S22        |

## 6. Open items

Items that depend on Atlassian platform or library behavior carry a verification flag and are tracked in `docs/ADR/spikes/verify-register.yaml`.

- OI-01: FIT claim set, maximum lifetime and whether a unique token ID exists that could support replay detection. **[VERIFY: SPK-01]**
- OI-02: Whether Custom UI can call `invokeRemote` from every module the app uses, or must go through resolvers, and the function invocation limits on that path. **[VERIFY: SPK-01]**
- OI-03: Which module types (UI, product triggers, scheduled triggers, Rovo actions) give the control plane a user token, a system token or neither. **[VERIFY: SPK-01]**
- OI-04: How multi-product installations (Jira, Confluence, JSM) map to installation contexts and one tenant. **[VERIFY: SPK-01]**
- OI-05: Site user-count limits for the test estate and whether the merge table in `docs/dev/test-estate.yaml` is needed. **[VERIFY: SPK-01]**
- OI-06: Teamwork Graph query scopes, frontend and backend call paths, returned identifiers and omission behavior. **[VERIFY: SPK-02]**
- OI-07: Product trigger event names, payload contents, delivery delay and retry behavior. **[VERIFY: SPK-03]**
- OI-08: Confluence page body formats that the importer must parse and render safely. **[VERIFY: SPK-03]**
- OI-09: Graphile Worker grants and job views needed by `pos_app` and `pos_kernel` under least privilege. **[VERIFY: SPK-04]**
- OI-10: Rovo action and `rovo:mcp` principal semantics, including whether the FIT always names the end user and how external MCP clients are identified. **[VERIFY: SPK-05]**
- OI-11: `app.rovo` metadata requirements and enforcement dates during judging. **[VERIFY: SPK-05]**
- OI-12: AI provider data handling and the data boundary of a Forge-hosted LLM option. **[VERIFY: SPK-06]**
- OI-13: KMS and the secret manager have no boundary of their own in S01 design §5.7; S22 should decide whether to add one.
- OI-14: S22 design §6.1 numbers boundaries TB-1 to TB-11 with a different split; S22 should adopt one numbering (see section 7).

## 7. Hand-off record

| Field              | Value                                                                                                                      |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| From               | S01 (foundation and developer experience)                                                                                  |
| To                 | S22 (operations and release)                                                                                               |
| Due                | 2026-12-11                                                                                                                 |
| Artifacts          | `docs/security/THREAT-MODEL.md` v0, `docs/security/DATA-CLASSIFICATION.md` v0, `docs/security/data-catalog.yaml` v0        |
| Canonical paths    | `docs/security/*` per S00 §19.10; S22 design text that points to `docs/operations/threat-model.md` should follow this path |
| Status             | Pending S22 acceptance                                                                                                     |
| Decision-log entry | To be recorded at acceptance (S01-AC-025)                                                                                  |

S22 acceptance checklist:

- [ ] Review every STRIDE row and confirm or change the owner spec and verification.
- [ ] Reconcile boundary numbering with S22 design §6.1 using the mapping below.
- [ ] Merge the S22 threat register (TM-01 to TM-30) into this file or link it from here.
- [ ] Resolve the data-classification open items DC-01 to DC-05 in [DATA-CLASSIFICATION.md](DATA-CLASSIFICATION.md).
- [ ] Record the hand-off in the decision log.

Boundary mapping between S01 design §5.7 and S22 design §6.1:

| S01                                            | S22                                         | Note                                                                |
| ---------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------- |
| TB-01 Browser ↔ Custom UI iframe               | TB-1                                        | Same boundary                                                       |
| TB-02 Custom UI ↔ Forge functions              | TB-1 (partly)                               | S22 has no separate bridge boundary                                 |
| TB-03 Forge → control plane                    | TB-2                                        | Same boundary                                                       |
| TB-04 Control plane ↔ Atlassian APIs           | TB-3                                        | Same boundary                                                       |
| TB-05 Atlassian events → Forge → control plane | TB-2                                        | S22 folds events into the Forge Remote ingress                      |
| TB-06 Control plane ↔ PostgreSQL               | TB-4                                        | S22 groups all data stores                                          |
| TB-07 Control plane ↔ object storage           | TB-4                                        | S22 groups all data stores                                          |
| TB-08 Control plane ↔ AI provider              | TB-5                                        | Same boundary                                                       |
| TB-09 Rovo and MCP → Forge actions             | TB-6                                        | Same boundary                                                       |
| TB-10 CI/CD ↔ cloud and Forge                  | TB-9                                        | Same boundary                                                       |
| TB-11 Operators ↔ production                   | TB-10                                       | Same boundary                                                       |
| TB-12 Telemetry                                | —                                           | No S22 equivalent; S22 covers log leakage under its threat register |
| —                                              | TB-7 Imported content and uploads → parsers | Covered here under TB-07 (T row)                                    |
| —                                              | TB-8 Control plane → external adapters      | Not modeled in S01 v0 (reference adapter only)                      |
| —                                              | TB-11 Tenant ↔ tenant                       | Covered here under TB-03, TB-06 and TB-07                           |
