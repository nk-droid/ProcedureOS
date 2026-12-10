---
id: ADR-004
title: PostgreSQL and event/outbox data design
status: Proposed
owner: S02
deciders: [architecture-owner, S02, S03, S10, S12, S22]
ratifyBy: 2026-12-11
date: 2026-12-10
decisions: [D-03, D-04, D-07, D-25]
spikes: [SPK-04]
---

# ADR-004 — PostgreSQL and event/outbox data design

`Proposed` stub created by S01 (T01-015). S02 completes it from the draft decision content in
`plans/specs/02-platform-kernel/design.md` §10.1 and ratifies it through `README.md` (task T02-044).
D-03 is listed for its outbox part only; D-03 itself is ratified in ADR-002.

## Context

ProcedureOS is multi-tenant and needs database-enforced tenant isolation (ADM-002) and state, audit
and event writes that commit in one transaction (SRS §11.2, §16.4), with a simple judge environment
and about one engineer-week of kernel budget. D-04 proposes PostgreSQL 16 with Kysely, plain SQL
forward-only migrations, row-level security keyed by `app.tenant_id`, and an application role that
cannot `UPDATE`/`DELETE` audit or immutable tables. D-07 fixes prefixed ULID identifiers with
Atlassian identifiers stored only as external references, and D-25 adds `data_origin` and
`namespace` to analytics-relevant records. Graphile Worker grants for `pos_app` and `add_job` inside
the caller's transaction are unconfirmed until SPK-04 reports [VERIFY: SPK-04].

## Decision drivers

Requirements in scope (T02-044): SRS §22.1 ADR-004, D-04, D-07, D-25. S02 ranks the drivers in the
ratification PR.

## Options considered

| Option                                                                   | Description                            | Assessment                                                                       |
| ------------------------------------------------------------------------ | -------------------------------------- | -------------------------------------------------------------------------------- |
| A. PostgreSQL 16 shared schema + RLS + Kysely + outbox + Graphile Worker | Single database, DB-enforced isolation | Draft: proposed                                                                  |
| B. Schema-per-tenant or database-per-tenant                              | Physical tenant separation             | Draft: rejected (multiplies migrations and connections; complicates judge setup) |
| C. PostgreSQL + Prisma/Drizzle ORM                                       | ORM-generated access layer             | Draft: rejected (hides SQL needed for locks and RLS)                             |
| D. PostgreSQL + logical decoding to Kafka/SQS                            | CDC-based events                       | Draft: rejected for R1 (infrastructure without need)                             |
| E. DynamoDB / Forge storage                                              | Non-relational store                   | Draft: rejected (no relational transactions; D-01)                               |

## Decision

To be ratified by 2026-12-11 by S02.

## Consequences

To be completed at ratification.

## Compliance checks

To be completed at ratification. Candidate checks from the draft: S01 migration lint (RLS and
insert-only helpers), cross-tenant suite, grant tests, `pos/no-raw-sql`.

## Revisit triggers

To be completed at ratification. Draft trigger for option D: more than 3 external event consumers or
throughput above 1 M events/day.

## Evidence

- Required: `spikes/SPK-04-graphile-worker.md` for `add_job` grants and in-transaction enqueue
  (`IN_PROGRESS`: offline run 2026-12-10, hosted repeat pending; Q03 and Q04 `CONTRADICTED`). T02-044 edge case: if SPK-04 contradicts an outbox assumption,
  this ADR is amended the same day with a `PRG-DEC` entry.

## Addenda

### 2026-12-10 — SPK-04 offline results (proposed amendment, pending PRG-DEC-01)

- **Q03 `CONTRADICTED`.** `graphile_worker.add_job` is `SECURITY INVOKER`. With only `EXECUTE` on
  `add_job`, `remove_job` and `complete_jobs`, `pos_app` gets `permission denied for function
add_jobs`.
- **Q04 `CONTRADICTED`.** Graphile Worker 0.18.1 enables row-level security, with no policies, on
  its `_private_*` tables. A non-owner role with full table grants is denied (`new row violates
row-level security policy for table "_private_tasks"`); only the owner can use them.
- **Proposed model.** The `graphile_worker` schema and its objects are owned by `pos_kernel`
  (`NOBYPASSRLS`; the owner is exempt from non-forced RLS). The migration runner installs and
  upgrades as `pos_migrator` with `SET ROLE pos_kernel`, which needs `GRANT pos_kernel TO
pos_migrator`. `pos_app` enqueues only through `kernel.enqueue_job`, a `SECURITY DEFINER` function
  owned by `pos_kernel` with a pinned `search_path` and `EXECUTE` revoked from `PUBLIC`. SPK-04 Q03b
  confirmed that enqueue through the wrapper stays atomic with the caller's transaction (rollback: 0
  jobs; commit: 1) and that `pos_app` has no direct table access.
- This keeps the in-transaction enqueue (S02-DR-085) instead of the RK-S02-01 post-commit fallback.
  The ADR stays `Proposed`; S02 design §3 (`graphile_worker.*` grants row) and S02-DR-085 are
  amended once PRG-DEC-01 is decided.
