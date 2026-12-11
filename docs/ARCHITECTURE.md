# Architecture

**Status:** v0 overview, 10 Dec 2026. It describes the code that exists and the decisions it follows. Every decision cited here is still `Proposed` in the [decision log](ADR/decision-log.md). The full v1 required by S01-DR-063 (normative sections generated from S00 architecture §§5–16, C4 diagrams, ERD, environment topology, compatibility and migration policies) is task T01-031.

Statements about Forge platform behaviour that spike SPK-01 has not confirmed carry a verify flag (`[VERIFY: SPK-nn]` with the spike number); they are collected in [Unverified platform behaviour](#unverified-platform-behaviour).

## System shape

ProcedureOS is a Forge app with a remote control plane (D-01, [ADR-001](ADR/ADR-001-forge-plus-remote-control-plane.md), `Proposed`). Forge provides the Atlassian-native surfaces; the control plane holds domain authority. A Forge-only design was rejected for R1 and R2 because durable long-running execution, single-transaction state + audit + outbox writes and compiler workloads do not fit Forge function limits and storage.

| Part                         | Runtime                                   | Responsibility                                                                                                                                 | Code                                    |
| ---------------------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| Custom UI                    | React 18 in Forge Custom UI iframes       | Presentation only. Never trusted for identity, tenant, permission or state                                                                     | `apps/web`                              |
| Forge functions              | Forge Node.js runtime                     | Thin adapters (resolvers now; triggers, Rovo and MCP later). No domain decisions, no authoritative state                                       | `apps/forge`                            |
| Control plane, `api` role    | Node.js 22, Fastify 5                     | Verifies Forge Invocation Tokens (FITs), derives the caller's context, runs queries and commands                                               | `apps/control-plane/src/main-api.ts`    |
| Control plane, `worker` role | Same image; Graphile Worker 0.18 (DL-006) | Outbox publication, timers, retries, projections. Today it runs the job runner and the outbox publisher; no task or consumer is registered yet | `apps/control-plane/src/main-worker.ts` |
| PostgreSQL 16                | Managed service; local Docker             | Authoritative state, audit, outbox, jobs. Roles in `apps/control-plane/db/bootstrap-roles.sql`                                                 | —                                       |
| Object storage               | S3-compatible                             | Evidence files and exports. Locally a SeaweedFS S3 gateway (DL-005)                                                                            | —                                       |

Hosting (D-21) is a managed container platform with managed PostgreSQL, S3-compatible storage, KMS and a secret manager, provisioned by S22. Until then an interim dev host may run the same image (DL-001). No hosted environment exists yet. Environments are `local`, `dev`, `staging` and `prod`; each Forge environment (`development`, `staging`, `production`) is bound to exactly one control-plane deployment (D-20, S01-DR-037).

## Modular monolith

The control plane is one deployable with two roles (D-02). Domain code is split into modules under `apps/control-plane/src/modules/<name>/`, each exposing only its `index.ts`. Twenty module placeholders exist: `tenancy`, `iam`, `source`, `context`, `compiler`, `extraction`, `designer`, `procedure`, `testing`, `runtime`, `work`, `evidence`, `audit`, `deviation`, `change`, `integration`, `agent-gateway`, `analytics`, `validation`, `ops`.

Shared infrastructure lives in `apps/control-plane/src/kernel/` (`config.ts`, `clock.ts`, `logging.ts`, `fit/`, `http/`) and, later, `packages/kernel`. `apps/control-plane/src/composition/industry.ts` is the only control-plane file allowed to import the manufacturing package (D-24).

Module rules (S00 §6):

1. A module reaches another module only through its `index.ts` or its domain events; no cross-module table access.
2. `pdl`, `compiler` and `runtime-core` (and `contracts`) are pure: no I/O, clock reads, randomness or environment access.
3. Core code never imports `packages/industry-manufacturing`; the industry module depends on core extension interfaces.
4. `apps/forge` holds no domain decision logic.
5. `apps/web` never computes authorization, obligations, coverage or dispositions; it shows server-computed read models.
6. Cycles between modules are broken with ports defined by the consuming spec.

## Packages and dependency rules

| Package                               | Pure | Owner   | Contents today                                                             |
| ------------------------------------- | ---- | ------- | -------------------------------------------------------------------------- |
| `@procedureos/contracts`              | Yes  | S02     | Envelopes, error catalog, ID formats, `getSystemStatus` request and result |
| `@procedureos/pdl`                    | Yes  | S06     | Placeholder                                                                |
| `@procedureos/compiler`               | Yes  | S06     | Placeholder                                                                |
| `@procedureos/runtime-core`           | Yes  | S10     | Placeholder                                                                |
| `@procedureos/kernel`                 | No   | S02     | Placeholder; SPK-04 Graphile Worker spike tests                            |
| `@procedureos/extension-sdk`          | No   | S02     | Placeholder                                                                |
| `@procedureos/atlassian-gateway`      | No   | S15     | Placeholder                                                                |
| `@procedureos/ui-kit`                 | No   | S17     | Placeholder                                                                |
| `@procedureos/industry-manufacturing` | No   | S13/S19 | Placeholder                                                                |
| `@procedureos/test-kit`               | No   | S21     | Placeholder                                                                |

`pnpm deps:check` runs dependency-cruiser with the rules below (`.dependency-cruiser.cjs`, S01-DR-010 to S01-DR-021). Zero violations are allowed and there is no baseline file. `tools/dev/test/deps-rules.test.ts` proves that each rule fails on a violating fixture.

| Rule                                   | Forbids                                                                                                                                                                                                                          |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R-DEP-01 module-isolation              | A file in `modules/<A>/` importing anything in `modules/<B>/` other than `modules/<B>/index.ts`                                                                                                                                  |
| R-DEP-02 no-circular                   | Any import cycle, including type-only edges                                                                                                                                                                                      |
| R-DEP-03a pure-no-core                 | Node built-ins in `src/` of `contracts`, `pdl`, `compiler`, `runtime-core`                                                                                                                                                       |
| R-DEP-03b pure-npm-allowlist           | npm packages in pure packages other than `zod`, `decimal.js`, `yaml`, `@noble/hashes`, `ulid`                                                                                                                                    |
| R-DEP-03c pure-direction               | Imports against the direction `contracts` ← `pdl` ← `compiler` ← `runtime-core` (for example `contracts` importing `pdl` or `kernel`)                                                                                            |
| R-DEP-03d pure-no-impure-workspace     | Pure packages importing any other workspace code (`apps`, `tools`, `fixtures`, non-pure packages)                                                                                                                                |
| R-DEP-04 industry-isolation            | Imports of `packages/industry-manufacturing` from anywhere except that package, `apps/control-plane/src/composition/industry.ts`, `tools/seed`, `tools/acceptance` and `fixtures/`                                               |
| R-DEP-05 web-layering                  | `apps/web` (non-test code) importing `kernel`, `compiler`, `runtime-core`, `atlassian-gateway`, `extension-sdk`, `industry-manufacturing`, `test-kit`, `apps/control-plane`, `apps/forge` or `@forge/api`                        |
| R-DEP-06 forge-layering                | `apps/forge` importing `kernel`, `pdl`, `compiler`, `runtime-core`, `industry-manufacturing`, `ui-kit`, `test-kit`, or source under `apps/control-plane/src` or `apps/web/src` (Forge uses the web build output as static files) |
| R-DEP-07 kernel-layering               | `packages/kernel` importing `apps/`, `pdl`, `compiler`, `runtime-core`, `atlassian-gateway`, `industry-manufacturing`, `ui-kit` or `extension-sdk`                                                                               |
| R-DEP-07b extension-sdk-contracts-only | `packages/extension-sdk` importing any workspace code other than `contracts`                                                                                                                                                     |
| R-DEP-08 db-access                     | `pg`, `kysely` or `graphile-worker` imported outside `packages/kernel`, `apps/control-plane/src` and `tools/`                                                                                                                    |
| R-DEP-09 test-kit-tests-only           | `test-kit` or Testcontainers imported outside tests (`*.test.ts(x)`, `test/`, `*.contract.ts`), `tools/` and `test-kit` itself                                                                                                   |
| R-DEP-10 not-to-dev-dep                | Production code in `apps/*/src` or `packages/*/src` importing a devDependency                                                                                                                                                    |
| R-DEP-10b no-unresolvable              | Imports that do not resolve                                                                                                                                                                                                      |
| R-DEP-10c no-deprecated-core           | Deprecated Node core modules (`punycode`, `domain`, `constants`, `sys` and others)                                                                                                                                               |
| R-DEP-11 boundary-registration         | `fastify` imported outside `apps/control-plane/src/kernel/http/`; other code registers through kernel `defineCommand` / `defineQuery` (S02, not built yet)                                                                       |

ESLint (`eslint.config.js`) adds rules that dependency-cruiser cannot express: pure packages may not use `Date.now()`, `new Date()`, `Math.random`, `performance.now`, `crypto`, dynamic `import()`, `require`, `process`, `fetch`, timers or browser globals (S01-DR-007); server code uses literal log event names (`pos/log-literal-message`) and no raw SQL outside `db/raw/` (`pos/no-raw-sql`); modules import Kysely as types only and do not call `JSON.parse`; `apps/forge` calls `asApp()` only inside `src/lib/gateway/`; Atlassian URLs appear only in the gateway (`pos/no-atlassian-url`). The rules live in `tools/dev/eslint-plugin-pos/`.

## IF-02 round trip

Interface IF-02 is the first authenticated call from Forge to the control plane: the Jira global page asks the control plane for `getSystemStatus`, a query that returns no tenant data and proves that the invocation was verified.

```mermaid
sequenceDiagram
  autonumber
  actor U as Jira user (site DEV-1)
  participant UI as Custom UI (apps/web, jira:globalPage)
  participant RS as Resolver (apps/forge)
  participant FG as Forge platform
  participant CP as Control plane api (kernel/http)
  participant JW as Forge JWKS
  U->>UI: Open the ProcedureOS global page
  alt Primary path (used by the UI today)
    UI->>FG: invokeRemote POST /v1/query/getSystemStatus
  else Fallback path (resolver exists, UI does not call it yet)
    UI->>RS: invoke getSystemStatus
    RS->>FG: api.invokeRemote to remote pos-control-plane
  end
  FG->>CP: HTTPS POST with Authorization Bearer FIT
  CP->>CP: Accept or mint x-pos-correlation-id
  CP->>JW: Fetch signing keys (cached up to 10 min, 5 s timeout)
  CP->>CP: Verify FIT and derive installation, cloudId, environment, principal, module
  CP->>CP: Drop identity fields from the body, validate the body with Zod
  CP-->>FG: 200 Ok envelope with SystemStatus and header x-pos-correlation-id
  FG-->>UI: Response
  UI-->>U: Invocation verified, environment, build SHA, server time
  Note over CP: A rejected FIT returns 401 UNAUTHENTICATED before any handler runs
```

### Control-plane steps

Code: `apps/control-plane/src/kernel/http/server.ts` and `apps/control-plane/src/kernel/fit/`.

1. **Correlation.** The inbound `x-pos-correlation-id` header is kept if it has the form `cor_<ULID>`; otherwise a new monotonic ULID is minted. The ID becomes the request ID, is returned in the `x-pos-correlation-id` response header and is repeated in the response envelope.
2. **FIT gate.** `POST /v1/query/getSystemStatus` runs the FIT check in an `onRequest` hook, before the body is parsed. The header must be `Authorization: Bearer <JWT>`. `jose` verifies the signature against a key from the JWKS cache (`FORGE_JWKS_URL`; 2 s timeout, 64 KiB cap, refresh at `max-age` clamped to 5 minutes to 24 hours, at most one extra refresh per 30 s for an unknown `kid`, keys dropped 24 hours after the last successful fetch). The checks are an algorithm allow-list (`FIT_ALLOWED_ALGS`, asymmetric only, default `RS256`), issuer (`FORGE_FIT_ISSUER`), audience (`FORGE_APP_AUDIENCE`, default `FORGE_APP_ID`), required `exp` and `iat`, a lifetime cap (`FIT_MAX_LIFETIME_SECONDS`) and a clock skew of up to 60 s (`FIT_CLOCK_SKEW_SECONDS`).
3. **Claims.** `claim-paths.ts` is the only file that knows FIT claim names. It extracts `app.installationId`, `app.id`, `app.environment.type` and `.id`, `app.module.type` and `.key`, `context.cloudId` and `principal` (absent for app-only calls). The verifier then requires `app.id` to equal `FORGE_APP_ID`, the environment ID to be in `FORGE_ALLOWED_ENVIRONMENT_IDS` and the environment type to be the one `POS_ENV` binds. The context builder maps the module key to a surface and principal kind through the surface registry (an unknown key is `FIT_MODULE_UNKNOWN`) and resolves the installation to a tenant (S03, IF-08; until then no installation is bound).
4. **Body.** Identity-like fields in the body (`tenantId`, `accountId`, `principal`, `installationId`, `cloudId`, `roles`, `permissions`, at the top level or inside `params`) are removed and logged as `security.body_identity_ignored`. The rest must match the strict Zod schema `GetSystemStatusRequest` (`{ query: 'getSystemStatus', schemaVersion: '1', params: {} }`).
5. **Response.** The handler returns `SystemStatus`: service, version, build SHA, the bound Forge environment type, `invocation { verified, surface, principalType, installationBound }` and server time. The surface comes from the surface registry.

Envelopes (`packages/contracts/src/envelope.ts`):

```ts
type Ok<T> = { ok: true; result: T; correlationId: string };
type Err = {
  ok: false;
  error: {
    code: ErrorCode;
    message: string; // safe default English text
    messageKey: string; // `errors.<CODE>`
    fieldErrors?: { path: string; code: string; message: string }[];
    retryable: boolean;
    retryAfterSeconds?: number;
    correlationId: string;
  };
};
```

| Condition                                                                                                                                                                                     | HTTP | Error code                                                   | Log event                                  |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | ------------------------------------------------------------ | ------------------------------------------ |
| Missing or malformed bearer token, invalid signature, algorithm not allowed, expired or not yet valid, wrong issuer or audience, `app.id` mismatch, missing claim, environment ID not allowed | 401  | `UNAUTHENTICATED`                                            | `fit.rejected` with a `FIT_*` reason       |
| JWKS unreachable, timed out or invalid                                                                                                                                                        | 503  | `DEPENDENCY_UNAVAILABLE` (retryable, `retryAfterSeconds: 5`) | `fit.rejected` with `FIT_JWKS_UNAVAILABLE` |
| Body fails the schema, is malformed or exceeds the route's body limit                                                                                                                         | 400  | `VALIDATION_FAILED` with `fieldErrors`                       | —                                          |
| Unknown route                                                                                                                                                                                 | 404  | `NOT_FOUND`                                                  | —                                          |
| Unhandled error                                                                                                                                                                               | 500  | `INTERNAL_ERROR`                                             | `http.unhandled_error`                     |

All 401 responses have the same body; the failure reason appears only in the log. A JWKS outage is never treated as acceptance. There is no setting that skips verification in any environment (S01-DR-045).

On success the control plane logs one `fit.verified` record with the correlation ID, installation ID, cloudId, environment type and ID, principal type, an HMAC pseudonym of the account ID (keyed by `TELEMETRY_PSEUDONYM_SALT`), module key and type, and surface. Raw tokens and raw account IDs are never logged; the logger also redacts `authorization`, `token` and `accountId` fields. Every request ends with an `http.request.completed` record. The tenant ID (cloudId × Forge environment, D-14) is derived later by S03 (IF-08) and is not part of this flow yet.

Other routes: `GET /v1/health` (unauthenticated liveness) and `GET /v1/ready` (internal readiness).

## Trust boundaries

The browser is never trusted for tenant, identity, permission, state or context facts. The only ingress to the control plane is Forge with a verified FIT. The trust boundaries (TB-01 browser ↔ Custom UI to TB-12 telemetry), their STRIDE threats, mitigations and verification tests are in the [threat model v0](security/THREAT-MODEL.md); TB-03 covers the Forge → control plane path described above. Data handling rules per classification are in [DATA-CLASSIFICATION.md](security/DATA-CLASSIFICATION.md).

## Decisions

ADRs, their status and ratification dates are listed in the [ADR index](ADR/README.md); the [decision log](ADR/decision-log.md) records `D-nn`, `DL-nnn` and `PRG-DEC-nn` decisions. The decisions this document relies on:

| ID     | Decision                                                                                              | Source                                                             |
| ------ | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| D-01   | Hybrid Forge app + remote control plane                                                               | [ADR-001](ADR/ADR-001-forge-plus-remote-control-plane.md)          |
| D-02   | Modular monolith: Node.js 22, TypeScript 5 strict, Fastify 5, one image with `api` and `worker` roles | [ADR-001](ADR/ADR-001-forge-plus-remote-control-plane.md)          |
| D-14   | Tenant = Atlassian site (cloudId) × Forge environment, derived only from verified FIT claims          | [ADR-010](ADR/ADR-010-tenant-isolation-upgrades.md)                |
| D-16   | Frontend: React 18, Vite, `@forge/bridge`, one SPA with several entry points                          | [ADR-001](ADR/ADR-001-forge-plus-remote-control-plane.md) addendum |
| D-18   | Observability: OpenTelemetry, `pino` logs with a redaction allow-list, `x-pos-correlation-id`         | Decision log                                                       |
| D-21   | Hosting on a managed container platform                                                               | [ADR-001](ADR/ADR-001-forge-plus-remote-control-plane.md) addendum |
| D-24   | Industry layer isolation                                                                              | [ADR-012](ADR/ADR-012-qualification-scope-and-authority.md)        |
| DL-001 | Interim dev host for the control plane                                                                | Decision log                                                       |
| DL-005 | SeaweedFS S3 gateway instead of MinIO for local storage                                               | Decision log                                                       |

## Unverified platform behaviour

The round trip has only been tested offline, with locally signed tokens. These assumptions in the code wait for SPK-01 ([report](ADR/spikes/SPK-01-forge-remote.md)):

- Custom UI `invokeRemote` from `@forge/bridge`: which modules support it, its request and response shape, and which manifest declarations it needs. The manifest declares a function resolver and a remote, but no endpoint module (SPK-01 Q01). [VERIFY: SPK-01]
- Forge attaches the FIT as an `Authorization: Bearer` header on remote calls from Custom UI and from functions (`api.invokeRemote`) (SPK-01 Q02, Q04). [VERIFY: SPK-01]
- FIT claim paths, issuer `forge/invocation-token` and signing algorithm `RS256` as assumed in `claim-paths.ts` and `config.ts` (SPK-01 Q04). [VERIFY: SPK-01]
- The JWKS URL and its rotation and caching behaviour (SPK-01 Q05). [VERIFY: SPK-01]
- Module type strings in FITs used for the surface mapping in `fit/surface.ts`, for example `jira:globalPage` (SPK-01 Q01, Q02). [VERIFY: SPK-01]
- How non-2xx statuses, custom headers such as `x-pos-correlation-id`, timeouts and size limits pass between the control plane and Custom UI; the UI reads the envelope `ok` field rather than the HTTP status for this reason (SPK-01 Q09, OQ-08). [VERIFY: SPK-01]
- Runtime identifier `nodejs22.x` and the Custom UI content security policy, which `apps/forge` checks for inline scripts (SPK-01 Q08). [VERIFY: SPK-01]
- Per-environment remote base URLs and the egress declaration `permissions.external.fetch.backend` (SPK-01 Q10, Q14; S01-DR-038). [VERIFY: SPK-01]
