---
id: SPK-04
title: Graphile Worker
owner: S02
status: IN_PROGRESS # PLANNED | IN_PROGRESS | COMPLETE
timebox: 2d
start: 2026-12-10
due: 2026-12-11
decisions: [D-03]
adrs: [ADR-002, ADR-004]
consumers: [S02, S10, S22]
---

# SPK-04 — Graphile Worker

## Summary

| Outcome      | Count |
| ------------ | ----- |
| OPEN         | 0     |
| CONFIRMED    | 6     |
| CONTRADICTED | 2     |
| PARTIAL      | 4     |
| UNRESOLVED   | 0     |

SPK-04 checks the Graphile Worker behaviors that the S02 jobs design (IF-06) and the S10
orchestration decision (D-03, ADR-002) rely on, before IF-06 code hardens around them. Questions
come from task T02-029, S02 requirements OQ-03 and S02-AC-051, every SPK-04 verify flag in S02
design, and S10 requirements OQ-3 (per-run queues).

**Status: offline run complete, hosted run pending.** All twelve questions were answered on
2026-12-10 by integration tests against PostgreSQL 16 in Docker (label `OFFLINE_FIXTURE`). Q07 and
Q08 still need the repeat on the reference hosting (ECS task stop) before the spike is `COMPLETE`.

**Headline results:**

- **Two contradictions (Q03, Q04).** `add_job` is `SECURITY INVOKER` and Graphile's private tables
  have row-level security enabled, so neither `EXECUTE`-only grants for `pos_app` nor a
  `pos_migrator`-owned schema with grants to `pos_kernel` works. A working model was found and
  tested: the schema is owned by `pos_kernel`, and `pos_app` enqueues through a `SECURITY DEFINER`
  wrapper. Enqueue stays atomic with the caller's transaction. Raised as PRG-DEC-01, with an ADR-004
  addendum.
- **Shutdown can lose a completion (Q07).** With default settings, `runner.stop()` resolves before
  the completion `UPDATE` is guaranteed to have run. A worker that exits right after `stop()` leaves
  the job locked, and it runs again after recovery. `completeJobBatchDelay: 0` fixes this (DL-006).
- **Per-run named queues hold up at 1,000 runs (Q12).** No advisory-lock serialization is needed,
  but drained queues leave rows behind until a `GC_JOB_QUEUES` cleanup runs (DL-006).
- **The job view has no payload (Q10).** `getBackgroundJobHealth` cannot filter
  `graphile_worker.jobs` by tenant as designed.

**Follow-ups:**

- Repeat Q07 and Q08 on the reference hosting (ECS task stop) with S22 (T02-029 step 2). Q01's
  restart and Q11's throughput should be repeated there too.
- PM decision on PRG-DEC-01 with S02 and S10, then amend S02 design §3 (`graphile_worker.*` row),
  S02-DR-085 and S02-DR-058 (runner step).
- S02: redesign the `getBackgroundJobHealth` tenant filter (Q10), add the `GC_JOB_QUEUES` cron and
  `completeJobBatchDelay: 0` to the worker configuration (DL-006).
- Exercise `backfillPeriod` (Q05) and 1/2/4 workers in separate processes (Q11).
- Resolve each SPK-04 verify flag in S02 design against these outcomes, or convert it to a `PRG-DEC`
  entry (S02 implementation plan §8, definition of done item 3).

## Environment

| Item                    | Value                                                                                                        |
| ----------------------- | ------------------------------------------------------------------------------------------------------------ |
| Run dates               | 2026-12-10 (offline); hosted runs not started                                                                |
| Evidence label          | `OFFLINE_FIXTURE`                                                                                            |
| graphile-worker version | 0.18.1, schema migration 20 (pinned exactly in `packages/kernel/package.json`)                               |
| PostgreSQL              | `postgres:16-alpine@sha256:a0aa83bb…` via Testcontainers 12.2.2                                              |
| Node                    | v22.24.0 (`.nvmrc`, DL-002)                                                                                  |
| Container runtime       | Colima (Docker) on a macOS laptop; the runners and the test share one Node process except Q08's child worker |
| Database roles          | `pos_migrator`, `pos_app`, `pos_kernel` from `apps/control-plane/db/bootstrap-roles.sql`                     |
| Hosting (hosted runs)   | Reference target ECS Fargate (D-21) or the interim dev host (DL-001); not yet available                      |
| Operator                | S02, workstream C (offline run by the implementation agent; review pending)                                  |

## Questions

Evidence for every row: [`evidence/SPK-04/20261210-qall-offline-observations.json`](evidence/SPK-04/20261210-qall-offline-observations.json),
produced by `packages/kernel/test/spikes/spk-04/graphile-worker.test.ts` (one `it` per question,
named by its question number).

<!-- prettier-ignore -->
| Q | Question | Method | Outcome | Evidence | Decision impact |
| --- | --- | --- | --- | --- | --- |
| Q01 | Do delayed jobs (`run_at` in the future) run no earlier than scheduled, with what pickup latency, and do they survive a worker restart? | Schedule at +2 s and +4 s, check nothing starts early, stop the runner before the second is due, start a new runner after `run_at` | CONFIRMED | `Q01` | S10 timers (D-03, ADR-002); job-freshness SLO |
| Q02 | What do the `job_key` modes (`replace`, `preserve_run_at`, `unsafe_dedupe`) do, including when the existing job is locked by a running worker? | Re-add with the same key while pending (`Q02`) and while running (`Q02b`) | CONFIRMED | `Q02`, `Q02b` | S02-DR-085; RK-S02-01; S10 dedupe |
| Q03 | Does `add_job` inside the caller's transaction enqueue atomically (rollback removes the job) when `pos_app` holds only `EXECUTE` on `add_job`, `remove_job` and `complete_jobs`? | Call `add_job` as `pos_app` with `EXECUTE`-only grants (`Q03`); then through a `SECURITY DEFINER` wrapper with commit and rollback (`Q03b`) | CONTRADICTED | `Q03`, `Q03b` | S02-DR-085; S02 design §3 grants; ADR-004; PRG-DEC-01 |
| Q04 | Can the migration runner install and upgrade the Graphile Worker schema as `pos_migrator` and then apply idempotent grants? | Install as `pos_migrator`, grant `pos_kernel` full access, run a worker; then transfer ownership and upgrade via `SET ROLE` | CONTRADICTED | `Q04` | S02-DR-058 migration runner; S02 design §3; PRG-DEC-01 |
| Q05 | Does each crontab tick execute once across two runner instances, and how does `backfillPeriod` behave? | Two runners with the same `* * * * *` crontab; count executions per tick | PARTIAL | `Q05` | S02-DR-090 |
| Q06 | What is the native retry/backoff shape (attempt counting, `max_attempts`, backoff formula), and can it be configured to full jitter? | Failing task; record `attempts`, `run_at` and `last_error`; read the installed `fail_jobs` SQL | CONFIRMED | `Q06` | DD-S02-03 (logical retries as new physical jobs) |
| Q07 | What does `runner.stop()` do: stop fetching, wait for in-flight jobs, abort signals; how does it interact with a SIGTERM grace period? | 2 s job; `stop()` then close the pool as a SIGTERM handler would; default settings vs `completeJobBatchDelay: 0` | PARTIAL | `Q07` | S02 shutdown sequence; `WORKER_SHUTDOWN_GRACE_MS`; DL-006 |
| Q08 | After a worker crash, does `force_unlock_workers(ids)` release its locked jobs; what is the default lock timeout; does `application_name` in `pg_stat_activity` identify live workers? | `SIGKILL` a child worker mid-job; run the sweeper query; read the installed SQL | CONFIRMED | `Q08` | S02-DR-093 sweeper; RK-S02-06 (2-minute recovery target) |
| Q09 | Is a batch `add_jobs` function available for the outbox publisher? | Inspect the installed schema; call it inside a transaction | CONFIRMED | `Q09` | S02 design publisher batching |
| Q10 | What are the names of the job tables/views that `pos_kernel` can read for tenant-scoped job health? | Inspect the installed schema, view columns and grants | PARTIAL | `Q10` | `getBackgroundJobHealth` (S02 design); S22 job-status queries (S22-DR-057) |
| Q11 | What throughput do trivial jobs reach on one worker, and how does it scale with 2 and 4 workers? | 4,000 no-op jobs per round with 1, 2 and 4 runners, concurrency 10 each | PARTIAL | `Q11` | S22-DR-064; S22 assumption A3 |
| Q12 | Do per-run named queues (`queue_name` such as `rt:<runId>`) hold up at 1,000 active runs, or is `pg_advisory_xact_lock` serialization needed? | 1,000 queues × 2 jobs; track concurrency and order per queue; count queue rows before and after `GC_JOB_QUEUES` | CONFIRMED | `Q12` | S10 OQ-3; S10 risk R10-4; DL-006 |

## Findings

### Q01 — Delayed jobs

- **Observation:** No job started before its `run_at`. Pickup was 18–49 ms after `run_at` across
  runs, at `pollInterval` 200 ms with database time (`useNodeTime` false). A job that fell due while
  no runner was active ran on the new runner's first poll, 521–531 ms after its `run_at` (the test
  restarts 500 ms after `run_at`).
- **Evidence:** `Q01` in the evidence file.
- **Consequence:** S10 can schedule timers as delayed jobs from `runtime_timers`. Local pickup
  latency is far inside the "jobs started ≤ 60 s after `run_at`" SLO (S22 design §8.5). The restart
  was in-process (`stop()` then a new `run()`); a container restart is part of the hosted repeat.

### Q02 — `job_key` modes and locked jobs

- **Observation:**
  - `replace` keeps a single row and replaces both payload and `run_at`.
  - `preserve_run_at` replaces the payload and keeps `run_at`.
  - `unsafe_dedupe` leaves the existing job untouched, payload included.
  - `remove_job` deletes an unlocked keyed job.
  - Replacing the key of a **running** job does not touch the running job's payload, but clears its
    key. A **new** job is created with the key and the new payload, and both jobs execute (`Q02b`).
- **Evidence:** `Q02`, `Q02b`.
- **Consequence:** The modes behave as S02-DR-085 assumes, so RK-S02-01 does not trigger. Because a
  replace during execution yields a second run, S02's idempotent job wrappers and S10's handlers must
  tolerate a duplicate for the same key.

### Q03 — `add_job` in the caller's transaction with `EXECUTE`-only grants

- **Observation:** **Contradicted.** As `pos_app` with only `EXECUTE`, `add_job` fails with
  `permission denied for function add_jobs`. `graphile_worker.add_job` is `SECURITY INVOKER`: it
  calls `add_jobs` and inserts into the `_private_*` tables with the caller's privileges.
- **Remediation tested (`Q03b`, CONFIRMED):** `kernel.enqueue_job(...)` is a `SECURITY DEFINER`
  function owned by `pos_kernel`, with a pinned `search_path`, `EXECUTE` revoked from `PUBLIC` and
  granted to `pos_app`. Called inside a `pos_app` transaction it is atomic: rollback leaves 0 jobs,
  commit leaves 1 job, and only the committed payload executes. `pos_app` still has no direct
  table access (`permission denied for table _private_jobs`).
- **Evidence:** `Q03`, `Q03b`.
- **Consequence:** The in-transaction enqueue of S02-DR-085 survives through the wrapper, so the
  RK-S02-01 fallback (post-commit insertion via the outbox) is not needed. The grant model in S02
  design §3 must change: raised as PRG-DEC-01, with the ADR-004 addendum of 2026-12-10.

### Q04 — Schema install and grants by the migration runner

- **Observation:** **Contradicted.**
  - `runMigrations` as `pos_migrator` installs the schema (migration 20), and the runner can be
    re-run.
  - With the schema owned by `pos_migrator`, granting `pos_kernel` full table, sequence and function
    privileges is not enough. The worker fails with `new row violates row-level security policy for
table "_private_tasks"`.
  - Graphile enables RLS, without forcing it, on `_private_job_queues`, `_private_jobs`,
    `_private_known_crontabs` and `_private_tasks`. It defines no policies, so only the owner (which
    bypasses non-forced RLS) can use them.
- **Working model (tested):**
  - Ownership of the schema and all its objects is transferred to `pos_kernel`, which is a
    `NOBYPASSRLS` role.
  - `GRANT pos_kernel TO pos_migrator` lets the runner later upgrade with `SET ROLE pos_kernel`;
    `runMigrations` succeeded that way.
  - `ALTER ... OWNER` needs `CREATE` on schema `kernel` for the new owner during the transfer, which
    is revoked again afterwards.
- **Evidence:** `Q04`; the transfer is the `TRANSFER_OWNERSHIP_SQL` block in the test file.
- **Consequence:** S02-DR-058's runner step becomes "install or upgrade Graphile Worker as
  `pos_migrator` under `SET ROLE pos_kernel`". The bootstrap migration adds `GRANT pos_kernel TO
pos_migrator`. This is part of PRG-DEC-01.

### Q05 — Crontab uniqueness across runners

- **Observation:** With two runners on the same database and the same `* * * * *` crontab, the tick
  ran exactly once, on one of the two runners. `_private_known_crontabs` recorded the identifier
  `spk_cron`.
- **Evidence:** `Q05`.
- **Consequence:** `defineCron` can rely on Graphile's crontab bookkeeping, so S02-DR-090 needs no
  extra once-per-tick guard. `PARTIAL` because `backfillPeriod` was not exercised (follow-up).

### Q06 — Native retries and backoff

- **Observation:** A failing task is retried with `attempts` counted per physical job and
  `last_error` set. The first retry was scheduled 2.71 s later. The installed SQL hard-codes
  `run_at = greatest(now(), run_at) + exp(least(attempts, 10))` seconds. There is no option for
  jitter or another formula.
- **Evidence:** `Q06`.
- **Consequence:** DD-S02-03 stands. Full-jitter logical retries must be implemented by the kernel
  as new physical jobs, with `max_attempts` set so Graphile's own backoff does not interfere.

### Q07 — `runner.stop()` and graceful shutdown

- **Observation:**
  - `stop()` stops fetching, waits for the running task function (resolved 1,989–2,009 ms
    into a 2 s job) and does not fire `helpers.abortSignal` during a normal stop.
  - **With the default `completeJobBatchDelay` (-1), the completion can be lost.** The test closed
    the pool right after `stop()` resolved, as a SIGTERM handler that exits would. The job row was
    left locked with `attempts` 1 and no error.
  - The cause is in 0.18.1 `dist/worker.js`: after a successful task the worker calls
    `completeJob(job)` without awaiting it, so `stop()` can resolve before the `UPDATE` runs.
  - With `completeJobBatchDelay: 0`, `gracefulShutdown` awaits the batcher's release, and the job
    row was gone when `stop()` resolved.
- **Evidence:** `Q07` (`default` and `completeJobBatchDelay0` variants).
- **Consequence:**
  - The worker configuration sets `completeJobBatchDelay: 0` (DL-006).
  - `WORKER_SHUTDOWN_GRACE_MS` must exceed the longest task, or long tasks must honor
    `helpers.abortSignal` (`gracefulShutdownAbortTimeout`).
  - A hosting grace shorter than 25 s forces a lower value (T02-029 edge case).
  - `PARTIAL` until the ECS task-stop repeat confirms the SIGTERM timeline.

### Q08 — Crash recovery with `force_unlock_workers`

- **Observation:**
  - After `SIGKILL` of a child worker mid-job, the job stays locked with `locked_by` set to the dead
    worker's ID.
  - The crashed session disappears from `pg_stat_activity`, while live workers stay visible by
    `application_name` (3 sessions in the run).
  - `force_unlock_workers(ids)` released the job, and a live runner picked it up 26–30 ms later.
  - The built-in stale-lock reset in the installed SQL is a hard-coded 4 hours.
- **Evidence:** `Q08`.
- **Consequence:** The 60-second kernel sweeper (S02-DR-093) is required to meet the 2-minute
  recovery target (RK-S02-06). It finds stale `locked_by` IDs with no matching `application_name`
  session and calls `force_unlock_workers`. Confirmed offline; the hosted repeat stays a follow-up.

### Q09 — `add_jobs` batch availability

- **Observation:** `graphile_worker.add_jobs(job_spec[])` exists. `job_spec` has the fields
  `identifier`, `payload`, `queue_name`, `run_at`, `max_attempts`, `job_key`, `priority` and
  `flags`. Two jobs were inserted in one call inside a transaction.
- **Evidence:** `Q09`.
- **Consequence:** The outbox publisher can batch with `add_jobs`. It must call it through the
  kernel wrapper pattern of Q03b, or as `pos_kernel`.

### Q10 — Job view names

- **Observation:**
  - Functions: `add_job`, `add_jobs`, `complete_jobs`, `force_unlock_workers`,
    `permanently_fail_jobs`, `remove_job`, `reschedule_jobs`.
  - One view, `graphile_worker.jobs`, with the columns `id`, `queue_name`, `task_identifier`,
    `priority`, `run_at`, `attempts`, `max_attempts`, `last_error`, `created_at`, `updated_at`,
    `key`, `locked_at`, `locked_by`, `revision` and `flags`. **It has no `payload` column.**
  - Tables: `_private_job_queues`, `_private_jobs`, `_private_known_crontabs`, `_private_tasks`,
    `migrations`.
- **Evidence:** `Q10`.
- **Consequence:** `getBackgroundJobHealth` cannot filter `graphile_worker.jobs` by
  `payload->>'tenantId'`. The options are:
  - read `_private_jobs` as the owner role (`pos_kernel`, per Q04);
  - put the tenant in the job key or queue name;
  - keep a kernel job ledger keyed by tenant.

  S02 chooses, and S22-DR-057 follows. `PARTIAL` because the names are known but the designed read
  path does not work.

### Q11 — Throughput

- **Observation:** Trivial no-op jobs, 4,000 per round, concurrency 10 per runner, all runners in
  one Node process:

  | Runners | Jobs/s (last run) | Range across runs |
  | ------- | ----------------- | ----------------- |
  | 1       | 2,946             | 2,562–2,948       |
  | 2       | 3,964             | 2,831–3,964       |
  | 4       | 3,591             | 2,712–3,752       |

- **Evidence:** `Q11`.
- **Consequence:** An engineering baseline (S22-DR-062), not a capacity figure: one laptop, one
  database container, runners sharing one event loop, so scaling flattens after 2 runners. `PARTIAL`
  until repeated with workers in separate processes on the reference hosting with S22.

### Q12 — Per-run named queues

- **Observation:**
  - 1,000 runs × 2 jobs on queues `rt:<runId>` drained in 1.6–2.2 s across runs.
  - At most one job per queue ran at a time, and order within each queue was FIFO.
  - After draining, `_private_job_queues` still held 1,000 rows (one per run).
    `WorkerUtils.cleanup({ tasks: ['GC_JOB_QUEUES'] })` removed all of them.
- **Evidence:** `Q12`.
- **Consequence:** Named queues are suitable for per-run serialization at this scale, so ADR-002
  does not need `pg_advisory_xact_lock`. The kernel adds a periodic `GC_JOB_QUEUES` cleanup (DL-006)
  so that queue rows do not grow with every run.

## Contradictions raised

| Question | Contradicted assumption                                                         | Raised as                               | Affected                                    |
| -------- | ------------------------------------------------------------------------------- | --------------------------------------- | ------------------------------------------- |
| Q03      | `pos_app` can enqueue with `EXECUTE`-only grants on Graphile functions          | PRG-DEC-01 (Proposed); ADR-004 addendum | S02 design §3, S02-DR-085, ADR-004          |
| Q04      | `pos_migrator` owns the Graphile schema and grants make it usable by the worker | PRG-DEC-01 (Proposed); ADR-004 addendum | S02 design §3, S02-DR-058, bootstrap grants |

Both were raised on 2026-12-10, the same day as the observation (T02-044 edge case). ADR-004 stays
`Proposed`; the PM decides PRG-DEC-01 with S02 and S10.

## Verify-register updates

No register entry changes status yet. The SPK-04 entries in `verify-register.yaml` stay `OPEN`
until the hosted repeat completes and S02 maps each flag to the outcomes above (follow-ups).

## Redaction checklist

- [x] No database passwords, connection strings with credentials, or secret-manager ARNs.
- [x] No Forge Invocation Tokens, user/system tokens, API tokens or `Authorization` headers.
- [x] No accountIds or email addresses in job payloads (synthetic payloads only).
- [ ] Cloud account IDs, hostnames and task ARNs from hosted runs truncated to the first 8
      characters plus `…` (hosted runs pending).
- [x] Screenshots blurred for credentials and account identifiers (none taken).
- [x] Evidence files named `<YYYYMMDD>-<qNN>-<desc>.<ext>` under `evidence/SPK-04/`.

## How to run

Offline evidence comes from `packages/kernel/test/spikes/spk-04/graphile-worker.test.ts`.
Prerequisites: Docker running locally (Testcontainers starts PostgreSQL 16); no Atlassian site or
credentials needed. Under Colima the harness sets `DOCKER_HOST` and
`TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE` automatically. To use an existing server instead, set
`SPK04_ADMIN_URL` to a superuser URL of a scratch database.

```sh
nvm use
pnpm install --frozen-lockfile
pnpm --filter @procedureos/kernel test:integration
```

The run takes 20–70 s (Q05 waits for the next minute boundary) and rewrites
`evidence/SPK-04/<YYYYMMDD>-qall-offline-observations.json`. Hosted evidence for Q07 and Q08 needs
the S22 dev stack or the interim dev host (DL-001): deploy the worker image, start a long job, stop
the task from the platform console or CLI, and record the task's stop timeline and the
recovered-job count (`pos_worker_recovered_jobs_total`).

```sh
pnpm verify-flags --check
```
