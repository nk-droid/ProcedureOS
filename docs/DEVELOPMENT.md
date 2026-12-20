# Development guide

How to set up a machine, run the local stack and tests, and take the Forge app live. For contribution rules (branches, commits, PRs, ADRs, secrets) see [CONTRIBUTING.md](../CONTRIBUTING.md); for the system design see [ARCHITECTURE.md](ARCHITECTURE.md).

## Prerequisites

| Tool              | Version                      | Notes                                                                              |
| ----------------- | ---------------------------- | ---------------------------------------------------------------------------------- |
| Node.js           | 22.24.0                      | Pinned by `.nvmrc` and `devEngines.runtime`; see [Toolchain pins](#toolchain-pins) |
| pnpm              | 11.17.0                      | Pinned by `packageManager`; for example `corepack enable pnpm`                     |
| Docker            | 24 or later, with Compose v2 | Docker Desktop or Colima                                                           |
| Forge CLI         | 16.1.0                       | Installed by `pnpm install` as a dev dependency of `apps/forge`                    |
| Atlassian account | Developer console access     | Forge work only                                                                    |

The expected versions are recorded in `tools/dev/versions.json`, which `pnpm run doctor` reads.

## Toolchain pins

- `.nvmrc` pins Node 22.24.0; run `nvm use` in the repository root.
- `package.json` `devEngines.runtime` pins Node 22.24.0 with `onFail: download`: when the Node on your `PATH` differs, pnpm downloads Node 22.24.0 and uses it to run package scripts. Commands you run outside pnpm (`node`, editor integrations) still use your local Node, so `nvm use` is still recommended.
- `engines.node` is `>=22.23.4 <23` and `engine-strict` is on, so `pnpm install` fails on any other Node line. The lower bound comes from `@forge/cli` (`^22.23.4`) and graphile-worker (`>=22.18`); see decision DL-002 in the [decision log](ADR/decision-log.md).
- `packageManager` is `pnpm@11.17.0`; `engines.pnpm` is `>=11.17.0`.
- All dependencies use exact versions (`save-exact`). Dependency build scripts are limited by `allowBuilds` in `pnpm-workspace.yaml`.

## First-time setup

```sh
nvm use
pnpm install                    # CI uses: pnpm install --frozen-lockfile
cp .env.example .env.local
pnpm run doctor
pnpm dev:up
pnpm turbo run build typecheck lint test
pnpm test:integration
```

`pnpm install` also runs `lefthook install` through the `prepare` script. `lefthook.yml` has no hooks configured yet.

### `pnpm run doctor`

Use `pnpm run doctor`, not `pnpm doctor`: without `run`, pnpm runs its own built-in `doctor` command instead of this script. It prints one line per check (`PASS`, `WARN` or `FAIL`, with a remediation hint) and exits non-zero on any `FAIL`:

| Check        | Passes when                                                                                                    |
| ------------ | -------------------------------------------------------------------------------------------------------------- |
| `node`       | The Node running the script is 22.24.0 (another 22.x is a warning)                                             |
| `pnpm`       | `pnpm --version` is 11.17.0 (another version is a warning)                                                     |
| `docker`     | The Docker daemon answers                                                                                      |
| `compose`    | Every running compose service is healthy (warning when the stack is not running)                               |
| `.env.local` | The file exists (warning if missing) and every key marked `# required` in `.env.example` has a non-empty value |

`pnpm run doctor --forge` adds two checks: the Forge CLI version (16.1.0) and `forge whoami`.

The keys marked `# required` are `POS_ENV`, `DATABASE_URL_APP`, `DATABASE_URL_KERNEL`, `DATABASE_URL_MIGRATOR`, `TELEMETRY_PSEUDONYM_SALT`, `CURSOR_HMAC_KEYS`, `FORGE_APP_ID` and `FORGE_ALLOWED_ENVIRONMENT_IDS`. `FORGE_ALLOWED_ENVIRONMENT_IDS` is empty in `.env.example`, so `doctor` fails until you set it. For local work any placeholder (for example `local-placeholder`) is enough; the real value comes from the Forge live steps below.

## Local stack

`docker-compose.yml` (project name `procedureos`) defines these services. Every image is pinned by digest. Credentials are fixed, non-secret local values listed in `.env.example`.

| Service          | Image                                  | Host port                | Purpose                                                                              |
| ---------------- | -------------------------------------- | ------------------------ | ------------------------------------------------------------------------------------ |
| `postgres`       | `postgres:16-alpine` (16.16)           | `${POS_PG_PORT:-5432}`   | Database `procedureos`; init scripts create the roles and set local passwords        |
| `s3`             | `chrislusf/seaweedfs` S3 gateway       | `${POS_S3_PORT:-9000}`   | S3-compatible object storage; static local identity from `tools/dev/compose/s3.json` |
| `s3-init`        | `amazon/aws-cli`                       | none                     | One-shot: creates bucket `pos-local-evidence` if it does not exist                   |
| `otel-collector` | `otel/opentelemetry-collector-contrib` | 4317 (gRPC), 4318 (HTTP) | Profile `otel` only; config `tools/dev/compose/otel-collector.yaml`                  |
| `jaeger`         | `jaegertracing/jaeger`                 | 16686 (UI)               | Profile `otel` only                                                                  |

The S3 gateway is SeaweedFS rather than MinIO because the MinIO community images could not be pulled on 10 Dec 2026 (decision DL-005). Hosted environments use the S22 object store.

Commands:

- `pnpm dev:up` runs `docker compose up -d --wait --wait-timeout 90 postgres s3`, then `docker compose run --rm s3-init`, and prints the time to healthy.
- `pnpm dev:down` runs `docker compose down`. The `pgdata` and `s3data` volumes are kept; `docker compose down -v` removes them.
- `docker compose --profile otel up -d` starts the collector and Jaeger (UI at `http://localhost:16686`). Point `OTEL_EXPORTER_OTLP_ENDPOINT` at `http://localhost:4318`.
- `pnpm dev:reset` drops and recreates the `procedureos` database (`DROP DATABASE … WITH (FORCE)`), then re-runs the role bootstrap and local-password scripts. Migrations and the demo seed are not wired yet; the command prints `MIGRATIONS_PENDING_IF04 SEED_PENDING_IF44`.

`pnpm dev:reset` refuses to run (exit code 2) unless `POS_ENV` is `local` (an unset `POS_ENV` counts as `local`) and every database URL that is set (`DATABASE_URL_APP`, `DATABASE_URL_KERNEL`, `DATABASE_URL_MIGRATOR`) has the host `localhost`, `127.0.0.1` or `postgres` (S01-DR-035). It checks the variables in your shell environment, not `.env.local`.

### Port overrides

If 5432 or 9000 is already in use (for example by another local PostgreSQL), choose other host ports with `POS_PG_PORT` and `POS_S3_PORT`. Docker Compose reads them from your shell or from a `.env` file in the repository root (gitignored); it does not read `.env.local`.

```sh
export POS_PG_PORT=55432 POS_S3_PORT=59000
pnpm dev:up
```

Then change the ports in `.env.local` to match: `DATABASE_URL_APP`, `DATABASE_URL_KERNEL`, `DATABASE_URL_MIGRATOR` and `S3_ENDPOINT`.

## Database roles

The roles come from `apps/control-plane/db/bootstrap-roles.sql` (owned by S02). The script is idempotent and never sets passwords. In the local stack it runs as a PostgreSQL init script (only when the `pgdata` volume is empty) and again on every `pnpm dev:reset`; `tools/dev/compose/20-local-passwords.sql` then sets the local passwords.

| Role                  | Login | Purpose                                                                                                                                       |
| --------------------- | ----- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `pos_migrator`        | Yes   | Runs migrations; the only role with `CREATE` on schema `public` (locally also `ALL` on the database)                                          |
| `pos_app`             | Yes   | Application role for the control plane                                                                                                        |
| `pos_kernel`          | Yes   | Kernel role; member of `pos_retention`                                                                                                        |
| `pos_analytics_ro`    | Yes   | Read-only analytics access                                                                                                                    |
| `pos_retention`       | No    | R1: purge of `SYNTHETIC` demo namespaces only, reached with `SET ROLE` from `pos_kernel` (T02-061, IF-57)                                     |
| `pos_tenant_resolver` | No    | Owns the `tenancy` resolver functions that `pos_app` calls before a tenant is bound; reads and inserts tenant identity columns only (T03-004) |
| `pos_qa_readonly`     | Yes   | Test verification on dev and staging only; never granted in production                                                                        |

Every role is `NOBYPASSRLS`, and every login role has `search_path = public, kernel`. `CREATE` on schema `public` is revoked from `PUBLIC`. `pos_migrator` may `SET ROLE pos_kernel` (without inheriting its privileges) so that kernel-owned schemas such as `graphile_worker` get the right owner, and `SET ROLE pos_tenant_resolver` so that migration 0006 creates the resolver functions under that owner. Table grants come from the migrations. The superuser is `postgres` (local password in `docker-compose.yml`).

## Migrations

Migrations are forward-only SQL files in `apps/control-plane/migrations`, numbered `NNNN_<module>_<desc>.sql` (`pnpm gen:migration`). The `migrate` role runs them as `pos_migrator` under an advisory lock, records each file's checksum in `kernel.schema_migrations`, and then installs the Graphile Worker schema owned by `pos_kernel`.

| Command           | What it does                                                          |
| ----------------- | --------------------------------------------------------------------- |
| `pnpm db:migrate` | Applies pending files, then installs or upgrades Graphile Worker      |
| `pnpm db:status`  | Lists every file as `applied`, `pending`, `drifted` or `missing-file` |
| `pnpm db:verify`  | Fails if an applied file changed or is missing                        |
| `pnpm db:check`   | Offline checks: file names, contiguous numbering                      |

They read `DATABASE_URL_MIGRATOR`, `TELEMETRY_PSEUDONYM_SALT` and `DB_SSL_MODE` from `.env.local`. In the image the same runner is `node migrate.js up|status|verify`. Exit codes: 0 ok, 1 failed, 2 usage, 3 checksum drift, 4 lock wait exceeded, 5 contract-phase migration blocked (set `POS_ALLOW_CONTRACT_PHASE=PRG-DEC-nn`), 78 invalid configuration.

## Environment variables

Copy `.env.example` to `.env.local` (gitignored). The control plane does not load `.env.local` by itself; export it into your shell first:

```sh
set -a; . ./.env.local; set +a
```

### Control plane `api` role (`packages/kernel/src/config/schema.ts`)

The `api` role validates these variables once at start-up (S02 design §4.7) and exits with code 78 on invalid configuration. Error messages name the keys but never print values; secret values are held in `Secret` wrappers that print as `[redacted]`. There is no setting that skips FIT verification, in any environment (S01-DR-045). The `worker` and `migrate` roles share the variables from `POS_ENV` to `OTEL_TRACES_SAMPLER_RATIO`.

| Variable                        | Required                     | Default                                                          | Meaning                                                                                                                                                                                       |
| ------------------------------- | ---------------------------- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POS_ENV`                       | Yes                          | none                                                             | `local`, `dev`, `staging` or `prod`. `local` and `dev` bind the Forge `development` environment, `staging` binds `staging`, `prod` binds `production` (S02-DR-005)                            |
| `POS_INSTANCE_ID`               | No                           | Host name                                                        | Instance label in logs and in `kernel.schema_migrations`                                                                                                                                      |
| `LOG_LEVEL`                     | No                           | `info`                                                           | `fatal`, `error`, `warn`, `info`, `debug` or `trace`; `prod` allows only `info`, `warn` and `error`                                                                                           |
| `POS_VERSION`                   | Outside `local`              | `0.0.0-local`                                                    | Semantic version reported by `/v1/health` and `getSystemStatus`                                                                                                                               |
| `POS_BUILD_SHA`                 | Outside `local`              | 40 zeros                                                         | 40-character hex git SHA of the build                                                                                                                                                         |
| `POS_EXPECTED_MIGRATION_HEAD`   | No                           | none                                                             | Migration file stem, such as `0002_kernel_audit`, that readiness expects as the newest applied migration; when unset, any applied migration passes                                            |
| `DB_SSL_MODE`                   | No                           | `verify-full`                                                    | `disable`, `require`, `verify-ca` or `verify-full`; `disable` only in `local`, `verify-full` in `prod`                                                                                        |
| `DB_CA_CERT_PATH`               | No                           | none                                                             | CA bundle for `verify-ca` and `verify-full`                                                                                                                                                   |
| `TELEMETRY_PSEUDONYM_SALT`      | Yes                          | none                                                             | Base64, at least 32 bytes. HMAC key for the account-ID pseudonyms in logs; a secret outside `local`                                                                                           |
| `OTEL_EXPORTER_OTLP_ENDPOINT`   | No                           | none                                                             | OTLP HTTP base URL; spans go to `<endpoint>/v1/traces`. Unset: no exporter or instrumentation is loaded and nothing is exported                                                               |
| `OTEL_TRACES_SAMPLER_RATIO`     | No                           | `1`; `0.1` in `prod`                                             | 0 to 1; at most 0.25 in `prod`. `0` records no spans                                                                                                                                          |
| `POS_PORT`                      | No                           | `8080`                                                           | Public listen port (all interfaces)                                                                                                                                                           |
| `POS_ADMIN_PORT`                | No                           | `9091`                                                           | Admin listen port for `/v1/ready` and `/metrics`; reachable by network policy only, never routed by the load balancer (S02-DR-125)                                                            |
| `DATABASE_URL_APP`              | Yes                          | none                                                             | `postgres://` URL for `pos_app`                                                                                                                                                               |
| `DATABASE_URL_KERNEL`           | Yes                          | none                                                             | `postgres://` URL for `pos_kernel`                                                                                                                                                            |
| `DATABASE_URL_REPLICA`          | No                           | none                                                             | Read replica; validated, not used yet                                                                                                                                                         |
| `DB_POOL_APP_MAX`               | No                           | `10`                                                             | `app` pool size, 1 to 100                                                                                                                                                                     |
| `DB_POOL_KERNEL_MAX`            | No                           | `4`                                                              | `kernel` pool size, 1 to 50                                                                                                                                                                   |
| `ARTIFACT_HMAC_KEY`             | Staging and production (api) | none                                                             | JSON `{"kid","key"}`, the key base64 of at least 32 bytes; signs published releases. Without it, development publishes unsigned                                                               |
| `ARTIFACT_SIGNING_KEY_REF`      | No                           | none                                                             | KMS key ARN or alias; a file path is accepted only in `local`. Checked but not read: there is no KMS signer yet                                                                               |
| `FORGE_APP_ID`                  | Yes                          | none                                                             | Forge app ARI (`ari:cloud:ecosystem::app/<uuid>`); the expected `app.id` claim                                                                                                                |
| `FORGE_APP_AUDIENCE`            | No                           | `FORGE_APP_ID`                                                   | Expected FIT `aud` (unconfirmed until SPK-01 Q04)                                                                                                                                             |
| `FORGE_FIT_ISSUER`              | No                           | `forge/invocation-token`                                         | Expected FIT issuer (unconfirmed until SPK-01 Q04)                                                                                                                                            |
| `FORGE_JWKS_URL`                | No                           | `https://forge.cdn.prod.atlassian-dev.net/.well-known/jwks.json` | HTTPS JWKS used to verify FIT signatures (unconfirmed until SPK-01 Q05)                                                                                                                       |
| `FORGE_ALLOWED_ENVIRONMENT_IDS` | Yes                          | none                                                             | Comma-separated, 1 to 50: environment ARIs as FITs carry them (`ari:cloud:ecosystem::environment/<uuid>/<uuid>`) or bare IDs                                                                  |
| `FIT_ALLOWED_ALGS`              | No                           | `RS256`                                                          | Comma-separated allowed signing algorithms; asymmetric algorithms only (unconfirmed until SPK-01 Q04)                                                                                         |
| `FIT_CLOCK_SKEW_SECONDS`        | No                           | `60`                                                             | Clock skew accepted for `exp`, `iat` and `nbf` (inclusive), 0 to 60                                                                                                                           |
| `FIT_MAX_LIFETIME_SECONDS`      | No                           | `3600`                                                           | Upper bound for `exp − iat`; placeholder until SPK-01 Q04 records the real FIT lifetime, 60 to 86400                                                                                          |
| `CURSOR_HMAC_KEYS`              | Yes                          | none                                                             | JSON array of one or two `{"kid", "key"}` objects with unique `kid`s; `key` is base64, at least 32 bytes. Signs pagination cursors; the second entry is the previous key in rotation          |
| `POS_DATA_REGION`               | Outside `local`              | `local:dev` in `local`                                           | `provider:region` label recorded on tenants this deployment provisions, such as `aws:us-west-2`                                                                                               |
| `RATE_LIMITS_JSON`              | No                           | S02-DR-140 defaults                                              | JSON object overriding any of `tenantCommands`, `principalCommands`, `tenantQueries`, `principalQueries`, `agentSurfaces`, `eventIngress` with `{"ratePerSecond", "burst"}`; not enforced yet |
| `REQUEST_MAX_BODY_BYTES`        | No                           | `262144` (256 KiB)                                               | Command body limit, 1 KiB to 2 MiB; query bodies are limited to 64 KiB                                                                                                                        |

The JWKS fetch has fixed limits (S02 design §5.1): a 2 s timeout including the body and a 64 KiB size cap. Keys refresh at the response's `max-age`, clamped to 5 minutes to 24 hours (1 hour without one), and are dropped 24 hours after the last successful fetch.

### Other variables

| Variable                                                                                      | Read by                                    | Meaning                                                                     |
| --------------------------------------------------------------------------------------------- | ------------------------------------------ | --------------------------------------------------------------------------- |
| `DATABASE_URL_MIGRATOR`                                                                       | `pnpm db:*`, `pnpm dev:reset` (host check) | Connection string for `pos_migrator`                                        |
| `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE` | Nothing yet                                | Local object storage settings for the evidence module                       |
| `POS_PG_PORT`, `POS_S3_PORT`                                                                  | Docker Compose                             | Host ports for `postgres` and `s3`                                          |
| `POS_WEB_ENTRY`                                                                               | `apps/web/vite.config.ts`                  | Custom UI entry to build; default `workspace`                               |
| `SPK04_ADMIN_URL`                                                                             | SPK-04 integration harness                 | Superuser URL of an existing PostgreSQL 16 to use instead of Testcontainers |
| `DOCKER_HOST`, `TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE`                                        | Testcontainers                             | Docker socket settings; see [Colima](#colima-and-testcontainers)            |
| `GITHUB_EVENT_PATH`                                                                           | `pnpm pr-refs`                             | Pull-request event file, set by GitHub Actions                              |

## Running the control plane locally

```sh
pnpm --filter @procedureos/control-plane dev
curl -fsS http://localhost:8080/v1/health
```

The `dev` script runs `tsx watch` and loads `.env.local` from the repository root if it exists. Variables already set in the shell take precedence over the file. `start:api`, `start:worker` and the container image read only the process environment.

| Route                            | Authentication | Purpose                                                               |
| -------------------------------- | -------------- | --------------------------------------------------------------------- |
| `GET /v1/health`                 | None           | Liveness: service, version, build SHA                                 |
| `GET /v1/ready`                  | None           | Readiness; internal only (not routed publicly in hosted environments) |
| `POST /v1/query/getSystemStatus` | FIT            | IF-02 round-trip query                                                |

Without a real Forge Invocation Token, `getSystemStatus` returns `401 UNAUTHENTICATED`; that is the expected local result. The FIT path is covered offline by unit tests that sign tokens with a local key pair and serve them from a local JWKS endpoint (`FitSigner` in `@procedureos/kernel/testing`).

For a production-style build: `pnpm --filter @procedureos/control-plane build` bundles `dist/main-api.js` and `dist/main-worker.js`; start them with the package scripts `start:api` and `start:worker`. The `worker` role reads the same database settings as `api` and runs the Graphile Worker job runner with the kernel's cron items and the outbox publisher (`PUBLISHER_BATCH_SIZE`, `PUBLISHER_POLL_MS`). The kernel crons ensure audit partitions (daily, 02:00 UTC), release jobs held by crashed workers (every minute) and purge expired idempotency records and published outbox rows (hourly). No module registers a task or subscribes to events yet, so committed events are marked published without deliveries. On SIGTERM both roles fail readiness at once and drain: the api for up to 10 s, the worker for `WORKER_SHUTDOWN_GRACE_MS` (running jobs are then aborted and retried later); a second signal exits 1.

### Traces and metrics

Both roles trace with OpenTelemetry (S02 design §8.3) only when `OTEL_EXPORTER_OTLP_ENDPOINT` is set. To see traces locally, run `docker compose --profile otel up -d`, set `OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318` in `.env.local` and open Jaeger at `http://localhost:16686`. A command, query, job attempt, publish batch and event delivery each get a span (`pos.command`, `pos.query`, `pos.job`, `pos.outbox.publish`, `pos.event.deliver`), with PostgreSQL and HTTP client spans beneath them. A job span links to the span that scheduled it through `traceparent` in the job's `__pos` metadata. SQL parameter values are never recorded, span attributes never carry a tenant ID, and no `traceparent` is sent to, or accepted from, another service. If the collector is unreachable, spans are dropped; requests never wait for it.

`GET /metrics` on the admin port serves the Prometheus metrics. The S02 series and their labels are listed in [docs/operations/metrics-catalog.md](operations/metrics-catalog.md), which is generated from `KERNEL_METRICS`; after changing the catalog, regenerate it with `POS_UPDATE_METRICS_DOC=1 pnpm --filter @procedureos/kernel exec vitest run src/telemetry/metric-catalog-doc.test.ts`. A process refuses to start (exit code 78) if any metric has a tenant or account label.

## Tests

- **Unit:** `pnpm test` runs Vitest in every workspace. Filter one package, for example `pnpm --filter @procedureos/control-plane test -- fit`.
- **Integration:** `pnpm test:integration` runs `test:integration` scripts one package at a time. Docker is required: Testcontainers starts its own PostgreSQL 16 container, independent of the compose stack. Suites live in `packages/kernel/test/integration/`, `packages/kernel/test/spikes/spk-04/` and `apps/control-plane/test/integration/` (180 s test and hook timeouts, files run sequentially). Set `POS_TEST_PG_ADMIN_URL` (kernel test kit) or `SPK04_ADMIN_URL` (SPK-04 spike) to use an existing PostgreSQL 16 instead.
- **Process:** `pnpm test:process` spawns worker processes (`packages/kernel/test/process/`) against a Testcontainers database to check the SIGTERM sequence and crash recovery in real time; the crash-recovery suite waits for the minute sweep, so the run takes about 2 minutes. `worker-restart.test.ts` SIGKILLs a worker at seeded points (inside and after job, delivery, publish and dead-letter transactions) and checks a second worker recovers each effect exactly once; set `POS_RESTART_SEED` to replay another order. Docker is required, as for integration tests.
- A run of the SPK-04 suite writes `docs/ADR/spikes/evidence/SPK-04/<yyyymmdd>-qall-offline-observations.json` (label `OFFLINE_FIXTURE`). Commit it only when you are updating the SPK-04 evidence on purpose.

### Database tests and tenant isolation

`@procedureos/kernel/testing` is the test kit for every module that owns tables (test code only; R-DEP-09b):

- `createTestDatabase({ setupSql })` starts PostgreSQL 16 once per test file, applies the real migrations, Graphile Worker and your `setupSql` to a template, and returns a copy of it with `postgres` (role URLs, `sql(text, params, role)`) and `db` (a kernel `Database` on `pos_app` and `pos_kernel`). `reset()` replaces the copy with a fresh one; `stop()` in `afterAll` drops it and, for the last copy in the file, stops the server.
- `crossTenantHarness(postgres, { table, row })` proves isolation for one tenant table and throws a `CrossTenantIsolationError` listing every failed probe. It checks that RLS is enabled and forced, then, as `pos_app` (or the `roles` you pass) with two tenants: tenant A cannot read, insert, update, move or delete tenant B's rows, and a session with no tenant set sees no rows and cannot insert. `row(n)` returns a valid row without `tenant_id`; use `n` to keep keys unique. The harness seeds one row per tenant as the superuser and rolls every probe back.

```ts
const tdb = await createTestDatabase();
await crossTenantHarness(tdb.postgres, {
  table: 'public.procedures',
  row: (n) => ({ id: `prc_${String(n).padStart(26, '0')}`, title: 'Example' }),
});
```

`packages/kernel/test/integration/rls-cross-tenant.test.ts` lists every tenant table in the migrated schema and fails when a migration adds one without a harness entry, so a new tenant table also needs a line there. Tables whose `tenant_id` may be null (platform rows, such as dead letters and feature flags) are not covered yet; the harness gains that mode when those tables arrive.

### Command conformance and audit proofs

The same kit proves a command against the pipeline (T02-023, T02-028). Describe the command once as a `StageMatrixSubject`: the definition as your module composes it, a `TestDatabase` with your tables, the bus parts (`audit` writer whose payload registry holds your audit payloads, `events` with `CommandRejected` and your events, `locks` for every aggregate you name in `expected`), the `stateTables` it writes, and `arrange(world)`, which seeds what one successful request needs in a fresh tenant and returns its `payload` and `expected` (and a `variant` payload if the command has one).

- `stageMatrix(subject)` returns one case per scenario: validation, principal policy, flag gate, deny, concealment, replay, key reuse, stale revision, handler error, contention and success. Each checks the outcome, the single audit row, events, jobs, the idempotency record and that a refusal changed nothing in `stateTables`. A case that cannot apply carries `notApplicable` with the reason: register it as skipped with that reason in its title. Commands without `expected` skip the stale case (set `expectsRevisions: true` if requests name aggregates although the command does not require them), and `AUTHENTICATED_ONLY` commands skip the deny case.
- `auditCoverage(subject)` checks that a success writes exactly one `COMMAND` row and that each refusal it can provoke for any command (S3–S6, S9–S12, S14) writes exactly one `REJECTION` row. S7, S8 and S13 failures depend on the command, so its own tests cover them. `uncoveredCommands(registry, names)` lists registered commands that have no subject. A registry-wide suite asserts that it is empty, so a command registered later fails the suite until someone adds its subject.
- `concurrentDuplicates(subject, { count: 20 })` sends the same request concurrently and returns how many times the handler ran (S02-AC-013).
- `restrictedAuditPayloadFields(payloads, loadDataCatalog())` lists fields of the registered audit payload schemas whose names match a column that `docs/security/data-catalog.yaml` classifies `RESTRICTED` (S02-DR-077). It must return an empty list.

```ts
const subject: StageMatrixSubject = { definition, db: tdb, bus, stateTables, arrange };
describe('myCommand', () => {
  for (const c of stageMatrix(subject)) {
    const marker = c.notApplicable === undefined ? '' : ` [not applicable: ${c.notApplicable}]`;
    it.skipIf(c.notApplicable !== undefined)(`${c.title}${marker}`, () => c.run());
  }
});
```

Examples: `packages/kernel/test/integration/pipeline-stage-matrix.test.ts` (`setFeatureFlag`, a flag-gated command and an `AUTHENTICATED_ONLY` command). Over HTTP, `apps/control-plane/test/integration/audit-coverage.test.ts` runs the audit coverage and catalog checks against every command that `registerProcessCommands` (`src/composition/command-registry.ts`) registers for `main-api.ts`. When a module adds a command there, add a fixture for it in that file.

## Custom UI build (web → Forge)

- `pnpm turbo run build --filter=@procedureos/web` builds `@procedureos/ui-kit` and the other workspace dependencies, then all four Custom UI entries (`workspace`, `issue-panel`, `macro`, `admin`) into `apps/forge/static/<entry>/`, with relative asset URLs, source maps and no inline scripts. Do not use `pnpm --filter @procedureos/web build` alone: it does not rebuild ui-kit, so the bundle can contain a stale ui-kit. `POS_WEB_ENTRY=<entry> pnpm --filter @procedureos/web build:entry` builds one entry. The output folders are gitignored.
- `pnpm --filter @procedureos/web dev` serves the shell with the dev harness fixtures (no Forge, no control plane); open `http://localhost:5173/entries/workspace/` (or another entry).
- The `apps/forge` `build` script (`scripts/check-static.mjs`) compiles nothing. It checks that `static/workspace/index.html` exists and contains no inline `<script>` and no inline event-handler attributes, which the Custom UI content security policy blocks. Forge functions are bundled by the Forge CLI at deploy time.
- `pnpm build` orders these correctly because `apps/forge` depends on `@procedureos/web`.
- **UI smoke.** `pnpm ui:smoke` (after the build above) serves each built entry from `apps/forge/static/`, opens it in headless Chrome with a fake Forge bridge answering from the dev harness fixtures, and fails on an uncaught exception, a React `console.error`, an empty `#root`, or a missing landmark (product header, Overview and the Control plane card for the workspace; the issue panel's Start qualification card; the placeholder for macro and admin). It also renders the workspace for each demo persona (U1, U2, U3, admin) and checks the menu items its beats need. This catches bundler-level failures that Vitest and jsdom cannot see, such as the `@atlaskit/icon/core/*` CommonJS default arriving as `{ default }` (React error #130, see `packages/ui-kit/src/tokens/cjsDefault.ts`). Chrome comes from `CHROME_PATH` or the default macOS and Linux locations; without it the command fails unless `UI_SMOKE_SKIP_NO_CHROME=1`. Screenshots go to `apps/web/.ui-smoke/` (gitignored). It takes about 10 seconds.

## Forge dev loop and live steps

Status on 10 Dec 2026: none of the steps below has been performed. The app is not registered, the manifest still contains placeholders, nothing is deployed or installed, and every SPK-01 question is `OPEN`. A person with the team's Atlassian account must do them, in this order. Run Forge CLI commands from the repository root with `pnpm forge …`, which runs the pinned CLI in `apps/forge` (it is a workspace dev dependency, so there is no global `forge` command). On first use the CLI asks whether to share usage analytics; to opt out without the prompt, run `pnpm forge settings set usage-analytics false` or set `FORGE_DISABLE_ANALYTICS=1`.

1. **Log in.** `pnpm forge login` with an Atlassian API token for the team account (the app must be owned by the team account, not a person). Check with `pnpm run doctor --forge`.
2. **Register the app.** `pnpm forge register`. Make sure `app.id` in `apps/forge/manifest.yml` is the registered ID and no longer the placeholder `ari:cloud:ecosystem::app/00000000-0000-4000-8000-000000000000`, and commit the change. Use the same ARI for `FORGE_APP_ID`.
3. **Set the remote base URL.** Replace the placeholder `baseUrl: https://cp.dev.procedureos.example` of remote `pos-control-plane` in `manifest.yml` with the HTTPS URL of the development control plane (step 6). How base URLs differ per Forge environment is still open (S01-DR-038, SPK-01 Q10).
4. **Build, lint and deploy.** `pnpm turbo run build --filter=@procedureos/web`, `pnpm ui:smoke`, `pnpm forge:lint`, then `pnpm forge:deploy:dev` (`forge deploy -e development --non-interactive`).
5. **Install on DEV-1.** `pnpm forge install --site <DEV-1 site> --product jira -e development`. Site keys are listed in [test-estate.yaml](dev/test-estate.yaml); do not commit site URLs.
6. **Run the control plane over HTTPS.** Forge sends remote requests from its own platform, so the control plane must be reachable from the internet; `forge tunnel` covers functions and Custom UI, not remotes (Forge remote and tunneling docs, read 11 Dec 2026). Use either the interim dev host (decision DL-001: the same image over HTTPS with managed PostgreSQL and secret injection; provider not chosen), or a local control plane (`pnpm --filter @procedureos/control-plane dev`) behind an HTTPS tunnel such as `ngrok http 8080`. Put the tunnel's HTTPS URL in `remotes[0].baseUrl` of `manifest.yml` in your working copy only (do not commit it), then run `pnpm forge deploy` and `pnpm forge install --upgrade` with the same site options as step 5. A changed remote, endpoint or base URL makes the deploy a major version: `forge deploy` stops at the lint approval `MAJOR_VERSION_RULE` ("egress modification"), so run `pnpm forge deploy --approve MAJOR_VERSION_RULE`, and existing installations only get the new version through `--upgrade`. This repeats whenever the tunnel URL changes.
7. **Configure the control plane.** Set `FORGE_APP_ID` to the registered ARI and `FORGE_ALLOWED_ENVIRONMENT_IDS` to the development environment's ID. `POS_ENV=local` or `dev` binds the Forge `development` environment; outside `local`, `TELEMETRY_PSEUDONYM_SALT` and `CURSOR_HMAC_KEYS` must be secrets. The control plane reads the environment ID from the FIT claim `app.environment.id`, which carries the full environment ARI (seen in the SPK-01 Q04 run on 10 Dec 2026). To find the ID, open the page once with any placeholder in `FORGE_ALLOWED_ENVIRONMENT_IDS`: the control plane logs `fit.rejected` with reason `FIT_ENVIRONMENT_NOT_ALLOWED` and the token's `environmentId` (logged only after the signature, issuer, audience and app ID checks pass). Copy that value into `.env.local` and restart the control plane so it rereads the file.
8. **Run SPK-01.** Follow [How to run in the SPK-01 report](ADR/spikes/SPK-01-forge-remote.md#how-to-run), record each outcome with redacted evidence, then run `pnpm verify-flags` and commit the register.

A successful round trip shows the ProcedureOS global page in Jira on DEV-1 with "Invocation verified", the environment, the build SHA and the server time, and the control plane logs one `fit.verified` record. Rejected tokens log `fit.rejected` with a reason code and return `401 UNAUTHENTICATED`.

The control plane maps the FIT's module key to a surface through its surface registry, which holds only the global page (`pos-workspace`) for now. If the page shows an error and the log says `fit.rejected` with reason `FIT_MODULE_UNKNOWN`, the FIT names a different module key (for example the endpoint module). The `fit.rejected` record includes that `moduleKey`; record it as SPK-01 Q04 evidence and add it to `S01_SURFACES` in `apps/control-plane/src/kernel/fit/surface-registry.ts`. Until S03 binds installations to tenants (IF-08), `fit.verified` logs `installationBound: false` and the page still renders, because `getSystemStatus` does not need a tenant. The control plane refuses to start (exit code 78) with `POS_ENV` set to `staging` or `prod` until a real tenant resolver is wired.

## Troubleshooting

**The ProcedureOS page in Jira stays on the grey loading skeleton, with no app errors in the console and no requests at the control plane.** Check that your DNS resolves the page's host. In DevTools → Elements, find the `<iframe>` whose `src` is on `*.cdn.prod.atlassian-dev.net`, then compare `dig +short <host>` with `dig +short @1.1.1.1 <host>`. Some ISP and router resolvers do not answer for these long generated hostnames (seen 11 Dec 2026), and a frame that fails to load logs nothing in the console. Fix: in Chrome, Settings → Privacy and security → Security → Use secure DNS → Cloudflare or Google, or set the system DNS servers to a public resolver, then hard-reload the page.

**Port 5432 or 9000 already in use.** `pnpm dev:up` fails with "port is already allocated" or "address already in use". Find the process with `lsof -nP -iTCP:5432 -sTCP:LISTEN`, or move the stack with `POS_PG_PORT` / `POS_S3_PORT` as described in [Port overrides](#port-overrides) and update the URLs in `.env.local`.

### Colima and Testcontainers

With Colima the `docker` CLI works, but Testcontainers looks for `/var/run/docker.sock` and fails to find a container runtime. Export:

```sh
export DOCKER_HOST="unix://$HOME/.colima/default/docker.sock"
export TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE=/var/run/docker.sock
```

The SPK-04 harness sets both automatically when `DOCKER_HOST` is unset and the active Docker context points at a Unix socket other than `/var/run/docker.sock` (as Colima's does). Other Testcontainers suites need the exports.

**Node version differs from 22.24.0.** Because of `devEngines.runtime`, the first `pnpm` script run downloads Node 22.24.0 (network required once; cached afterwards), so `node -v` in your shell can differ from the Node that scripts use. `pnpm run doctor` reports the Node it runs under. If the download is not possible, install 22.24.0 with `nvm install` and run `nvm use`. `pnpm install` itself fails on Node outside `>=22.23.4 <23` because `engine-strict` is on.

**`dev:up` times out.** Inspect `docker compose ps` and `docker compose logs postgres s3`. Role and password init scripts run only when the `pgdata` volume is empty; after changing `bootstrap-roles.sql`, run `pnpm dev:reset` or recreate the volume with `docker compose down -v`.

**Control plane exits with code 2.** The message `Invalid configuration: <KEY>: <reason>` names the variable to fix. The usual cause is an empty `FORGE_ALLOWED_ENVIRONMENT_IDS`, a missing `.env.local` (the `dev` script prints "not found. Continuing without it."), or, for `start:api` and the image, variables not exported into the process environment.

**`apps/forge` build fails with "missing static/workspace/index.html".** Run `pnpm --filter @procedureos/web build` first, or use `pnpm build`, which builds `apps/web` before `apps/forge`.
