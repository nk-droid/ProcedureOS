---
id: ADR-001
title: Forge plus remote control plane
status: Proposed
owner: S01
deciders: [architecture-owner, S02, S03, S15]
ratifyBy: 2026-12-10
date: 2026-12-10
decisions: [D-01, D-02, D-16, D-21]
spikes: [SPK-01]
---

# ADR-001 — Forge plus remote control plane

Forge-only versus Forge plus a remote control plane, including the modular-monolith decision (D-02),
the hosting addendum (D-21) and the frontend addendum (D-16). Answers SRS §25 Q1 and the first ADR
required by SRS §22.1. Source: `plans/specs/01-foundation-devex/design.md` §10.1 and
`plans/specs/00-program/architecture.md` §4.

## Context

ProcedureOS must be a genuine Forge app (SRS §2.1) whose Forge modules, installation and Atlassian
integration are central, while also providing:

- durable long-running execution, from minutes to months (SRS §9.6);
- transactional consistency of state, audit and outbox (SRS §9.2, §16.4);
- CPU-heavy compilation (NFR-PERF-003);
- analytics projections (NFR-SCALE-003);
- strict tenant isolation (ADM-001, ADM-002).

Forge functions have bounded execution time and invocation patterns, and Forge storage and Forge SQL
have operation limits [VERIFY: SPK-01]. Atlassian product events are asynchronous, with delays of up
to 3 minutes (SRS §2.4).

## Decision drivers

1. Correctness of durable execution and single-transaction writes.
2. Server-side authority with verified identity (SRS §13.7).
3. Forge-native experience (judging criterion "Technological Implementation" and SRS §2.1).
4. Operational simplicity for a 12-day R1 and judge-environment stability.
5. Future Marketplace distribution.
6. Testability (Testcontainers, deterministic replay).

## Options considered

| Option                                                                   | Description                                                                                                        | Assessment                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A. Forge-only                                                            | Custom UI + Forge functions + Forge storage / Forge SQL + async events + scheduled triggers                        | Keeps all data on Atlassian infrastructure. But durable months-long execution, RLS and insert-only grants, outbox semantics, delayed jobs and compiler workloads would have to fit function time limits and storage quotas, and SRS §13.7 requires durability evidence we cannot produce by 22 Dec. **Rejected for R1/R2**; revisit in R3 if Forge SQL and queues mature. |
| B. Hybrid: Forge app + remote control plane (Forge Remote, FIT-verified) | Forge owns modules, identity entry, events, Rovo/MCP and lifecycle; the remote owns domain authority on PostgreSQL | Meets the durability, transactional and testability drivers; Forge remains the product surface. Requires FIT verification, hosting operations and a data-residency disclosure. **Chosen.**                                                                                                                                                                                |
| C. Remote-first app with a thin Forge wrapper                            | UI served from the remote; Forge used only for installation                                                        | Violates "not a superficial wrapper" (SRS §2.1); poorer native UX. **Rejected.**                                                                                                                                                                                                                                                                                          |
| D. Hybrid with microservices                                             | Separate deployables per SRS §16.3 service                                                                         | Operational overhead without workload justification (SRS §16.3, §25 Q1). **Rejected for R1/R2**; the modular monolith with enforced boundaries (D-02) keeps extraction possible (S01-DR-101).                                                                                                                                                                             |

## Decision

Option B, with a **modular monolith** control plane: Node.js 22 LTS, TypeScript 5 strict, Fastify 5;
one container image with `api` and `worker` roles (D-01, D-02).

- Forge functions are thin adapters with no domain decisions (S00 §6 rule 4).
- All Forge → control-plane traffic carries a Forge Invocation Token (FIT) verified against the
  Forge JWKS with environment binding.
- Tenant identity is derived only from verified FIT claims (D-14, ratified in ADR-010).
- Toolchain pins that implement this decision are recorded in the decision log as `DL-002` (Node
  22.24.0) and `DL-003` (TypeScript 5.9.x, ESLint 9.x).

**Ratification note.** This ADR is `Proposed`. S01-AC-019 asks for ratification by 10 Dec EOD so
IF-01/IF-02 are not blocked, but ratification is a decision for the architecture owner and the
deciders in review, not for the author. SPK-01 has **not** run against a live Forge site yet: every
outcome in `spikes/SPK-01-forge-remote.md` is `OPEN`, so the ratification guard in `README.md`
(cited spikes `CONFIRMED` or `PARTIAL`) is not met and `pnpm adr:lint` rejects `Accepted` while
SPK-01 is `PLANNED`. To ratify: the SPK-01 operator records the first live observations (status
`IN_PROGRESS`), the deciders approve in the PR, and the PR sets `status: Accepted` and appends
`Accepted` rows for D-01, D-02, D-16 and D-21 to `decision-log.md`. Foundation work (IF-01/IF-02)
proceeds on the proposed decision because option B does not hinge on any single SPK-01 answer;
every platform-specific statement stays flagged until SPK-01 reports. If SPK-01 contradicts remote
invocation for a required surface, this ADR is amended with a resolver-fallback addendum (T01-016
edge case).

## Consequences

- (+) Durable execution, single-transaction writes and mature tooling (PostgreSQL, Testcontainers).
- (+) Forge remains the integration and UX surface.
- (−) Customer data is processed outside Atlassian infrastructure. This must be disclosed in
  `docs/SECURITY.md` and the Marketplace listing (S22); data residency becomes a hosting decision
  (S01 OQ-02).
- (−) Hosting availability becomes ours (NFR-REL-005, S22).
- (−) Two deploy targets per release (Forge + control plane). Compatibility rule: control plane N
  supports Forge app N−1.

## Compliance checks

- Dependency rules R-DEP-05 and R-DEP-06 (no domain logic in `apps/web` or `apps/forge`).
- FIT verification tests: S01-AC-018 and the S02 FIT suite (valid, tampered, `alg: none`, HS256,
  expired, wrong `aud`/`iss`, other environment, missing claims).
- `forge lint` in `ci / forge-lint` (S01-DR-031).
- Deploy records showing both targets per release (S01-DR-039).

## Revisit triggers

- SPK-01 contradicts remote invocation for a required surface.
- Forge introduces durable workflow or queue primitives that meet SRS §9.6.
- Marketplace program requirements change.
- Cost or operations effort exceeds budget (program risk R-12).

## Evidence

- `spikes/SPK-01-forge-remote.md` — status `PLANNED`; all 14 questions `OPEN` on 2026-12-10.
- IF-02 round-trip evidence (T01-014) — to be stored in `spikes/evidence/SPK-01/`; not yet captured.
- Hosting evidence for the D-21 addendum — supplied by S22 (S22 design §10, DD-01/DD-02).
- `spikes/platform-constraints.md` — PC-1 to PC-8, all `OPEN`.

### Open verification items

Each item below is unconfirmed until the named SPK-01 question records an outcome with evidence.

- Forge function execution limits and Forge storage / Forge SQL operation limits that motivate
  rejecting option A (PC-7) [VERIFY: SPK-01].
- Custom UI remote invocation (`invokeRemote` or equivalent bridge API) works from `jira:globalPage`
  and the other required surfaces (Q01) [VERIFY: SPK-01].
- Forge functions (resolvers, triggers, scheduled triggers, lifecycle handlers, Rovo actions) can
  call the remote with a FIT (Q02) [VERIFY: SPK-01].
- Product and lifecycle events can be delivered to the remote directly or must be relayed by a
  function (Q03) [VERIFY: SPK-01].
- FIT format: signing algorithm, `kid`, issuer, audience, expiry, and claim paths for installation,
  app, environment, cloudId and principal, which D-14 tenant derivation depends on (Q04)
  [VERIFY: SPK-01].
- JWKS URL, key rotation cadence and cache headers (Q05) [VERIFY: SPK-01].
- Environment-specific remote base URLs, otherwise manifest templating per S01-DR-038 (Q10)
  [VERIFY: SPK-01].
- Remote invocation timeout and request/response size limits (Q09) [VERIFY: SPK-01].
- Egress / remote declaration syntax and the admin consent text shown at install (Q14)
  [VERIFY: SPK-01].
- Current Forge runtime identifier and Node version, and Custom UI CSP support for web workers and
  WebAssembly needed by the frontend addendum (Q08) [VERIFY: SPK-01].

## Addenda

### Hosting addendum (D-21)

Containerized control plane on a managed container platform with managed PostgreSQL 16,
S3-compatible object storage, KMS and a secret manager in one region; infrastructure as code with
OpenTofu/Terraform (S22). Reference target: AWS ECS Fargate + RDS PostgreSQL + S3 + KMS + Secrets
Manager.

An interim dev host is allowed until S22 IaC lands, provided it runs the same image over HTTPS with
managed PostgreSQL and secret injection. This is recorded as `DL-001` in `decision-log.md`.

### Frontend addendum (D-16)

React 18 + TypeScript + Vite, Atlaskit components and tokens, `@forge/bridge`, TanStack Query,
memory/hash routing inside Custom UI, `@xyflow/react` + `elkjs`, CodeMirror 6, FormatJS; one SPA
with multiple entry points. CSP compatibility of web workers and WebAssembly is verified by SPK-01
Q08 [VERIFY: SPK-01]. The React 18.3 pin is recorded as `DL-004`.
