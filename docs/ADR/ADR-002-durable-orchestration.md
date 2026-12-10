---
id: ADR-002
title: Durable orchestration engine selection
status: Proposed
owner: S10
deciders: [architecture-owner, S10, S02, S22]
ratifyBy: 2026-12-11
date: 2026-12-10
decisions: [D-03]
spikes: [SPK-04]
---

# ADR-002 — Durable orchestration engine selection

`Proposed` stub created by S01 (T01-015). S10 completes it from the draft decision content in
`plans/specs/10-execution-runtime/design.md` §10 ("ADR-002") and ratifies it through `README.md`
(task T10-002). Evidence comes from S02's SPK-04.

## Context

SRS §9.6 and §16.2 require durable timers, queues and recovery while ProcedureOS execution semantics
stay authoritative, and §16.2 forbids running a bespoke engine alongside a second orchestration
engine. D-03 proposes a ProcedureOS state machine on PostgreSQL plus a transactional outbox plus
Graphile Worker (S02 IF-06) for advance, delayed timer, reconciliation and recovery jobs, behind an
`Orchestrator` port so that Temporal stays a later option. The Graphile Worker behaviors this relies
on (delayed jobs, job keys, cron, retries, graceful shutdown, per-run queues) are unconfirmed until
SPK-04 reports [VERIFY: SPK-04].

## Decision drivers

Requirements in scope (T10-002): NFR-REL-001, RUN-008, RUN-009, SRS §16.2. S10 ranks the drivers in
the ratification PR.

## Options considered

| Option                                                 | Description                                                                                | Assessment                                                                     |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| A. PostgreSQL state machine + outbox + Graphile Worker | State, audit and outbox commit in one transaction; jobs via Graphile behind `Orchestrator` | Draft: proposed (D-03)                                                         |
| B. Temporal                                            | External workflow engine                                                                   | Draft: rejected for R1/R2 (extra cluster and operations; dual source of truth) |
| C. AWS Step Functions                                  | Managed state machines                                                                     | Draft: rejected (vendor lock-in; state split)                                  |
| D. Forge async events / queues                         | Platform-native async processing                                                           | Draft: rejected (limits, up to 3-minute delays, storage limits)                |

## Decision

To be ratified by 2026-12-11 by S10.

## Consequences

To be completed at ratification. The draft records risk ownership of timer and recovery correctness,
mitigated by the sweeper, restart tests (S10-AC-026), property tests and R2 chaos tests.

## Compliance checks

To be completed at ratification. T10-002 requires the `Orchestrator` interface signature verbatim.

## Revisit triggers

To be completed at ratification. Draft trigger: sustained advance lag above 5 s p95 at target load,
or a need for cross-region workflow replication, leads to a Temporal adapter evaluation (T10-062, R2
W10).

## Evidence

- Required: `spikes/SPK-04-graphile-worker.md` with outcomes for delayed jobs, job keys, cron,
  graceful shutdown and per-run queues (`IN_PROGRESS`: offline run 2026-12-10, hosted repeat
  pending).

## Addenda

### 2026-12-10 — SPK-04 offline results (no change to the decision)

- **Delayed jobs (Q01) `CONFIRMED`:** jobs never started before `run_at`; pickup was 18–49 ms late at
  a 200 ms poll interval, and an overdue job ran on the first poll after a runner restart.
- **Job keys (Q02) `CONFIRMED`:** `replace`, `preserve_run_at` and `unsafe_dedupe` behave as
  documented. Replacing the key of a running job clears the key on the running job and creates a new
  job, so both run; S10 handlers must be idempotent.
- **Cron (Q05) `PARTIAL`:** one execution per tick across two runners; `backfillPeriod` not
  exercised.
- **Graceful shutdown (Q07) `PARTIAL`:** `runner.stop()` waits for running tasks, but with default
  settings the completion write can be lost if the process exits right after `stop()`; set
  `completeJobBatchDelay: 0` (DL-006). The ECS task-stop repeat is pending.
- **Per-run queues (Q12) `CONFIRMED`:** with 1,000 runs × 2 jobs on `rt:<runId>` queues, at most one
  job per queue ran at a time and order within a queue was FIFO, so advisory-lock serialization is
  not needed. Drained queues leave rows until `GC_JOB_QUEUES` cleanup runs (DL-006).
