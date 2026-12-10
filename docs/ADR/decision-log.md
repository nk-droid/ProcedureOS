# Decision log

Record of every ProcedureOS architecture and program decision: the S00 canonical decisions (`D-nn`),
program decisions (`PRG-DEC-nn`) and engineering decisions that do not need an ADR (`DL-nnn`). Each
log is append-only (S01-DR-053): rows are never edited or removed, and a status change is a new row
with the same ID, appended in the same PR as the ADR change. The last row for an ID is its current
status. The log is seeded on 2026-12-10
with D-01 to D-25 from `plans/specs/00-program/architecture.md` §4. Each `D-nn` must reach
`Accepted` or `Amended` by its ratify-by date (PRG-001).

<!-- prettier-ignore -->
| ID | Date | Title | Status | Owner | Source | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| D-01 | 2026-12-10 | Hybrid: Forge app + remote control plane; Forge-only rejected for R1/R2 | Proposed | S01 | S00 §4; [ADR-001](ADR-001-forge-plus-remote-control-plane.md) | Ratify by 2026-12-10 with ADR-001 (S01-AC-019); SPK-01 live run pending; open items flagged in ADR-001; amend if SPK-01 contradicts |
| D-02 | 2026-12-10 | Modular monolith control plane: Node.js 22 LTS, TypeScript 5 strict, Fastify 5; one image with `api` and `worker` roles | Proposed | S01 | S00 §4; [ADR-001](ADR-001-forge-plus-remote-control-plane.md) | Ratify with ADR-001; toolchain pins in DL-002 and DL-003 |
| D-03 | 2026-12-10 | Durable orchestration: PostgreSQL state machine + transactional outbox + Graphile Worker behind an `Orchestrator` port | Proposed | S10 | S00 §4; [ADR-002](ADR-002-durable-orchestration.md) | Ratify by 2026-12-11; spike SPK-04; outbox part also in ADR-004 |
| D-04 | 2026-12-10 | PostgreSQL 16, Kysely, forward-only SQL migrations, RLS on every tenant table, no `UPDATE`/`DELETE` on audit or immutable tables | Proposed | S02 | S00 §4; [ADR-004](ADR-004-postgres-and-outbox.md) | Ratify by 2026-12-11 |
| D-05 | 2026-12-10 | State + audit hybrid, not full event sourcing | Proposed | S02 | S00 §4; [ADR-005](ADR-005-state-plus-audit.md) | Ratify by 2026-12-11 |
| D-06 | 2026-12-10 | PDL: YAML authoring, JSON canonical form, Zod source of truth, constrained expression language with a Pratt parser | Proposed | S06 | S00 §4; [ADR-003](ADR-003-pdl-schema-expression-language-versioning.md) | Ratify by 2026-12-12 |
| D-07 | 2026-12-10 | IDs: prefixed ULIDs; Atlassian identifiers stored only as external references | Proposed | S02 | S00 §4; [ADR-004](ADR-004-postgres-and-outbox.md) | Ratify by 2026-12-11 |
| D-08 | 2026-12-10 | Hashing: SHA-256 over RFC 8785 canonical JSON; HMAC-SHA256 release-artifact signing | Proposed | S06 | S00 §4; [ADR-003](ADR-003-pdl-schema-expression-language-versioning.md) | Ratify by 2026-12-12 |
| D-09 | 2026-12-10 | Evidence storage: reference Atlassian objects by default; object storage only for new artifacts | Proposed | S12 | S00 §4; [ADR-006](ADR-006-evidence-object-storage.md) | Ratify by 2026-12-13 |
| D-10 | 2026-12-10 | Atlassian API access only through `packages/atlassian-gateway`, two transports with identical principal policy | Proposed | S03 | S00 §4; [ADR-008](ADR-008-user-vs-app-context.md) | Ratify by 2026-12-11; spikes SPK-01, SPK-03 |
| D-11 | 2026-12-10 | Evaluation-principal model: interactive as user; app principal only for admin-approved register scopes | Proposed | S05 | S00 §4; [ADR-011](ADR-011-context-coverage.md) | Ratify by 2026-12-12; spike SPK-02 |
| D-12 | 2026-12-10 | Teamwork Graph = discovery only; never establishes negatives or coverage | Proposed | S05 | S00 §4; [ADR-007](ADR-007-teamwork-graph.md) | Ratify by 2026-12-12; spike SPK-02 |
| D-13 | 2026-12-10 | Agent/MCP security: single agent gateway, tool classes, no `CONTROLLED` tools in R1/R2 | Proposed | S16 | S00 §4; [ADR-009](ADR-009-agent-security.md) | Ratify by 2026-12-15; spike SPK-05 |
| D-14 | 2026-12-10 | Tenant = Atlassian site (cloudId) × Forge environment, derived only from verified FIT claims | Proposed | S03 | S00 §4; [ADR-010](ADR-010-tenant-isolation-upgrades.md) | Ratify by 2026-12-11; spike SPK-01 |
| D-15 | 2026-12-10 | AI provider: `AiProvider` port, Anthropic default adapter, tenant opt-in, usable with AI disabled | Proposed | S07 | S00 §4; [ADR-003](ADR-003-pdl-schema-expression-language-versioning.md) AI addendum | Ratify by 2026-12-13; spike SPK-06 |
| D-16 | 2026-12-10 | Frontend stack: React 18, TypeScript, Vite, Atlaskit, `@forge/bridge`, TanStack Query, one SPA with entry points | Proposed | S01 | S00 §4; [ADR-001](ADR-001-forge-plus-remote-control-plane.md) frontend addendum | S00 ratify-by 2026-12-11, with ADR-001; CSP check SPK-01 Q08 pending; React pin DL-004 |
| D-17 | 2026-12-10 | Validation: Zod at every boundary; JSON Schemas generated for tools and PDL | Proposed | S02 | S00 §4 | No ADR; ratify by 2026-12-11 in the PRG-001 review |
| D-18 | 2026-12-10 | Observability: OpenTelemetry, `pino` logs with redaction allow-list, `x-pos-correlation-id` | Proposed | S22 | S00 §4 | No ADR; ratify by 2026-12-12 in the PRG-001 review; backend and SLOs in ADR-017 |
| D-19 | 2026-12-10 | Testing: Vitest, fast-check, Testcontainers PostgreSQL, Playwright, k6, axe-core | Proposed | S21 | S00 §4 | No ADR; ratify by 2026-12-11 in the PRG-001 review |
| D-20 | 2026-12-10 | Environments `local`, `dev`, `staging`, `prod`; judge deployment is `prod`, frozen at submission | Proposed | S03 | S00 §4; [ADR-010](ADR-010-tenant-isolation-upgrades.md) | Ratify by 2026-12-11 |
| D-21 | 2026-12-10 | Hosting: containerized control plane on a managed platform, managed PostgreSQL, S3-compatible storage, KMS, secret manager, OpenTofu/Terraform | Proposed | S01 | S00 §4; [ADR-001](ADR-001-forge-plus-remote-control-plane.md) hosting addendum | S00 ratify-by 2026-12-11, with ADR-001; interim dev host DL-001 |
| D-22 | 2026-12-10 | Time: UTC everywhere, `Clock` port, recorded `evaluationTime` reused on retry and replay | Proposed | S10 | S00 §4; [ADR-013](ADR-013-decision-revalidation.md) | S00 §4 says ratify by 2026-12-12; ADR-013 ratify-by is 2026-12-13 |
| D-23 | 2026-12-10 | Decimal semantics: `decimal.js` with string transport; no binary floats in PDL | Proposed | S06 | S00 §4; [ADR-003](ADR-003-pdl-schema-expression-language-versioning.md) | Ratify by 2026-12-12 |
| D-24 | 2026-12-10 | Industry layer isolation: manufacturing in `packages/industry-manufacturing` via `IndustryModule`; lint-enforced | Proposed | S13 | S00 §4; [ADR-012](ADR-012-qualification-scope-and-authority.md) | Isolation section ratify by 2026-12-12; full ADR-012 by 2026-12-13 (ruling R-20) |
| D-25 | 2026-12-10 | Data origin and namespace on every record that feeds analytics, dossiers or claims | Proposed | S02 | S00 §4; [ADR-004](ADR-004-postgres-and-outbox.md) | Ratify by 2026-12-11 |
| DL-001 | 2026-12-10 | Interim dev host for the control plane until S22 IaC lands | Proposed | S01 | [ADR-001](ADR-001-forge-plus-remote-control-plane.md) hosting addendum; S01 design §10.1; T01-013 | Same image over HTTPS with managed PostgreSQL and secret injection; accepts only development-environment FITs (S01-DR-037); provider not chosen yet (OQ-02, with S22); ends when S22 provisions dev (PA-S01-08); fallback HTTPS tunnel to a local control plane (RK-S01-03) |
| DL-002 | 2026-12-10 | Node toolchain pinned to Node 22.24.0 | Proposed | S01 | S01-DR-002; `.nvmrc`; root `package.json` `engines`, `devEngines.runtime` | `.nvmrc` and pnpm `devEngines.runtime` pin 22.24.0; `engines.node` tightened from `>=22.11 <23` (S01-DR-002) to `>=22.23.4 <23` because `@forge/cli` requires `^22.23.4` and graphile-worker requires `>=22.18` |
| DL-003 | 2026-12-10 | TypeScript pinned to 5.9.x and ESLint to 9.x | Proposed | S01 | S01-DR-002, S01-DR-005, S01-DR-006; D-02 | TypeScript 7 and ESLint 10 exist, but typescript-eslint supports TypeScript < 6.1; S01-DR-002 and D-02 specify TypeScript 5.x and S01-DR-006 specifies ESLint 9 flat config; revisit when typescript-eslint supports a newer TypeScript major |
| DL-004 | 2026-12-10 | React pinned to 18.3 | Proposed | S01 | D-16; [ADR-001](ADR-001-forge-plus-remote-control-plane.md) frontend addendum | React 19 is current, but D-16 specifies React 18; an upgrade is a D-16 amendment reviewed by S17, including a re-check of SPK-01 Q08 (Custom UI CSP) |
| DL-005 | 2026-12-10 | Local S3-compatible storage uses the SeaweedFS S3 gateway instead of MinIO | Proposed | S01 | S01 design local stack; `docker-compose.yml` | MinIO community images could not be pulled (`pull access denied`) on 2026-12-10; SeaweedFS `server -s3` on port 9000 (override `POS_S3_PORT`) with static local credentials in `tools/dev/compose/s3.json`; bucket `pos-local-evidence` created by an aws-cli init container; local development only, hosted environments use the S22 object store |
| DL-006 | 2026-12-10 | Graphile Worker runtime settings: `completeJobBatchDelay: 0`, periodic `GC_JOB_QUEUES` cleanup, kernel stale-lock sweeper | Proposed | S02 | [SPK-04](spikes/SPK-04-graphile-worker.md) Q07, Q08, Q12 | With the default `completeJobBatchDelay` (-1) a completion written during shutdown can be lost and the job re-runs; per-run named queues leave one `_private_job_queues` row per run until `cleanup({ tasks: ['GC_JOB_QUEUES'] })`; the built-in stale-lock reset is 4 h, so the S02-DR-093 sweeper stays required |
| PRG-DEC-01 | 2026-12-10 | Response to SPK-04 Q03/Q04: `graphile_worker` schema owned by `pos_kernel`; `pos_app` enqueues only through `kernel.enqueue_job` (SECURITY DEFINER) | Proposed | PM | [SPK-04](spikes/SPK-04-graphile-worker.md) Q03, Q03b, Q04; [ADR-004](ADR-004-postgres-and-outbox.md) addendum; S02 design §3 | Keeps in-transaction enqueue (S02-DR-085) without direct table grants, instead of the RK-S02-01 post-commit fallback; the migration runner upgrades via `SET ROLE pos_kernel` (`GRANT pos_kernel TO pos_migrator`); needs the PM decision with S02 and S10, then S02 design §3 and S02-DR-085 are amended |

## ID families

Three ID families share this log (PA-S01-09, ratified in S00 architecture.md §19.10):

| Family       | Format                        | Scope                                                                                                                                                                                                                                        | Who records it                               | How it is ratified                                                                                                |
| ------------ | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `D-nn`       | `D-01` to `D-25`              | Canonical program decisions in S00 architecture.md §4                                                                                                                                                                                        | S01 seeds them; ADR owners update the status | Through the ADR named in the S00 register; D-17, D-18 and D-19 have no ADR and are ratified in the PRG-001 review |
| `PRG-DEC-nn` | `PRG-DEC-01`, `PRG-DEC-02`, … | Program decisions taken by the PM: scope-triage deferrals (`DEFERRED(R2, PRG-DEC-nn)`, PRG-006), production-freeze overrides (S01-DR-040), contract-phase migrations (`-- pos:contract-phase PRG-DEC-nn`), responses to spike contradictions | PM                                           | PM decision with the affected owners; the row is the record                                                       |
| `DL-nnn`     | `DL-001`, `DL-002`, …         | Engineering decisions that do not warrant an ADR: interim hosting, toolchain pins and exceptions, test-estate merge-table choices, CODEOWNERS transfers                                                                                      | S01 (or the deciding spec, reviewed by S01)  | Merged PR that appends the row                                                                                    |

Rules:

- IDs are never reused. `PRG-DEC` and `DL` numbers are assigned in order of appending.
- Add new rows at the bottom of the table, in date order. An ID repeats only as a status change:
  the new row must change Status (`pnpm adr:lint` rejects a repeat with the same status), and its
  Notes say what triggered the change (for example `Ratified in ADR-001 review`).
- `Status` uses the ADR vocabulary: `Proposed`, `Accepted`, `Amended`, `Superseded`, `Rejected`,
  `Deprecated`.
- `Source` links the ADR, spec section or task that carries the rationale; `Notes` holds the
  ratify-by date, spike dependencies and anything a reader needs to interpret the status.
