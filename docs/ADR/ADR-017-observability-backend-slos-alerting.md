---
id: ADR-017
title: Observability backend, SLOs and alerting
status: Proposed
owner: S22
deciders: [architecture-owner, S22, S02]
ratifyBy: 2026-12-12
date: 2026-12-10
decisions: []
spikes: []
---

# ADR-017 — Observability backend, SLOs and alerting

`Proposed` stub created by S01 (T01-015). S22 completes it from the draft inputs in
`plans/specs/22-operations-release/design.md` §8 and §10 (DD-03) and ratifies it through
`README.md`. No S00 `D-nn` decision maps to this ADR; it builds on D-18, which has no ADR in S00
architecture.md §4.

## Context

D-18 fixes OpenTelemetry traces and metrics, `pino` structured logs with a redaction allow-list and
the `x-pos-correlation-id` header, but not the telemetry backend, SLOs or alerting. IF-47 (12 Dec)
needs a working backend for logs, metrics and traces, and S22-DR-055, S22-DR-058 and S22-DR-059
define dashboards, alerts, and availability and latency SLIs. The S22 draft (DD-03) proposes
CloudWatch and X-Ray through an OpenTelemetry collector, so the backend stays substitutable at the
collector. R1 and judge-period SLOs are measured internally and never published as claims.

## Decision drivers

Requirements in scope: NFR-MAINT-003, NFR-MAINT-004, NFR-REL-005, S22-DR-049 to S22-DR-059. S22
ranks the drivers in the ratification PR.

## Options considered

| Option                                                             | Description                                   | Assessment                        |
| ------------------------------------------------------------------ | --------------------------------------------- | --------------------------------- |
| A. CloudWatch / X-Ray via OpenTelemetry collector; OTLP in the app | Managed backend, collector-level substitution | Draft: proposed (DD-03)           |
| B. Self-hosted Grafana stack                                       | Operate our own telemetry backend             | Draft: rejected (operations cost) |
| C. Vendor SDKs in the application                                  | Instrument with a vendor's SDK                | Draft: rejected (lock-in)         |

## Decision

To be ratified by 2026-12-12 by S22.

## Consequences

To be completed at ratification.

## Compliance checks

To be completed at ratification. Candidate checks: S22-DR-050 end-to-end correlation test; redaction
canary tests (S02); dashboards and alerts as code under `infra/modules/observability` (S22-DR-055).

## Revisit triggers

To be completed at ratification.

## Evidence

- No spike dependency. Evidence is the IF-47 definition of done (S22 design §8.6).

## Addenda

None.
