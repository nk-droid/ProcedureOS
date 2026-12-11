# ProcedureOS

ProcedureOS helps supplier-quality teams turn approved Confluence procedures into controlled work in Jira. It is an Atlassian Forge app backed by a remote control plane. Forge owns the Atlassian-native parts: modules, UI surfaces, identity entry points, product events, Rovo, MCP and the installation lifecycle. The control plane owns domain authority: compiling procedures written in the Procedure Definition Language (PDL), authorization, durable execution, obligations, evidence, qualification, change control, audit and analytics. The first industry package is Manufacturing Operations (supplier qualification). ProcedureOS is being built for Atlassian Codegeist 2026.

**Status:** Phase 0 / Wave 0: foundation and spikes.

The repository contains the monorepo skeleton, toolchain and governance tooling, a local Docker stack, and the code for the first authenticated round trip (Custom UI → Forge Remote → control-plane query `getSystemStatus`). That round trip has not been run against a live Atlassian site yet (spike SPK-01 is planned). No product features exist yet, and most packages are placeholders.

## Honesty labels

Every test result, report, demo artifact and pull request states its evidence label:

| Label             | Meaning                                                                              |
| ----------------- | ------------------------------------------------------------------------------------ |
| `LIVE`            | Run against a real Atlassian site and a deployed control plane, with no fake adapter |
| `OFFLINE_FIXTURE` | Run against fakes or fixtures                                                        |
| `SYNTHETIC`       | Uses generated data                                                                  |

Nothing in this repository is `LIVE` yet. See [CONTRIBUTING.md](CONTRIBUTING.md#honesty-labels).

## Architecture in brief

A hybrid of a Forge app and a remote control plane (decision D-01, [ADR-001](docs/ADR/ADR-001-forge-plus-remote-control-plane.md), still `Proposed`). The control plane is a modular monolith (D-02): one Node.js 22 / Fastify 5 image with `api` and `worker` roles, and PostgreSQL 16 as the authoritative store. Every Forge → control-plane call carries a Forge Invocation Token (FIT) that the control plane verifies against the Forge JWKS. Details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Repository layout

```text
apps/
  control-plane/        Control plane: kernel (config, FIT verification, HTTP server, logging),
                        20 module placeholders, api and worker entry points, db/ role bootstrap
  forge/                Forge app: manifest.yml, resolver function, remote client,
                        forge-env.schema.json; static/ is build output from apps/web
  web/                  Custom UI single-page app (React 18, Vite); workspace entry
packages/
  contracts/            Envelopes, error catalog, ID formats, getSystemStatus contract (pure)
  kernel/               Placeholder; SPK-04 Graphile Worker spike tests
  pdl/ compiler/ runtime-core/                         Pure packages (placeholders)
  atlassian-gateway/ extension-sdk/ ui-kit/ test-kit/  Placeholders
  industry-manufacturing/                              Placeholder (D-24 industry layer)
tools/
  dev/                  doctor, local stack, generators, verify-flags, ADR/glossary/docs lint,
                        pr-refs, ESLint plugin
  contract-check/ seed/ traceability/                  Placeholders (S21, S19, S21)
types/                  Type-only shim used by the pure packages
docs/                   Architecture, development guide, glossary, ADRs, spikes, security,
                        test estate
docker-compose.yml      Local stack: PostgreSQL 16, S3-compatible storage, optional OTel profile
```

Root configuration: `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `tsconfig.base.json`, `eslint.config.js`, `.dependency-cruiser.cjs`, `.prettierrc.json`, `lefthook.yml`, `.nvmrc`, `.npmrc`, `.env.example`.

## Prerequisites

- Node.js 22.24.0 (`.nvmrc`; `nvm use` selects it)
- pnpm 11.17.0 (`packageManager` in `package.json`)
- Docker 24 or later with Compose v2 (Docker Desktop or Colima)
- For Forge work only: an Atlassian developer account; the Forge CLI 16.1.0 is installed as a dev dependency of `apps/forge`

See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) for details and troubleshooting.

## Quick start

```sh
nvm use
pnpm install
cp .env.example .env.local      # non-secret local defaults
pnpm run doctor                     # checks Node, pnpm, Docker, compose health, .env.local
pnpm dev:up                     # PostgreSQL + S3 gateway; waits until healthy
pnpm turbo run build typecheck lint test
pnpm test:integration           # Docker required (Testcontainers)
```

`pnpm run doctor` reports `FORGE_ALLOWED_ENVIRONMENT_IDS` as missing until you set it; any placeholder works for local development (see [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md#environment-variables)).

## Forge dev loop

The Forge app has not been registered, deployed or installed yet. The steps a person must perform (login, `forge register`, setting the remote base URL, deploy, install on DEV-1, control plane over HTTPS) are listed in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md#forge-dev-loop-and-live-steps).

## Commands

All root scripts in `package.json`:

| Command                 | What it does                                                                                                  |
| ----------------------- | ------------------------------------------------------------------------------------------------------------- |
| `pnpm build`            | `turbo run build` in every workspace (tsc, esbuild bundle for the control plane, Vite for `apps/web`)         |
| `pnpm typecheck`        | `turbo run typecheck` (`tsc --noEmit` per workspace)                                                          |
| `pnpm lint`             | `turbo run lint` (ESLint with `--max-warnings 0` per workspace)                                               |
| `pnpm lint:root`        | ESLint on the root `eslint.config.js`                                                                         |
| `pnpm test`             | `turbo run test` (Vitest unit tests)                                                                          |
| `pnpm test:integration` | `turbo run test:integration --concurrency=1` (Docker required)                                                |
| `pnpm test:process`     | `turbo run test:process --concurrency=1`: worker process suites (Docker required, about 2 minutes)            |
| `pnpm format`           | Prettier, write mode                                                                                          |
| `pnpm format:check`     | Prettier, check mode                                                                                          |
| `pnpm deps:check`       | dependency-cruiser rules R-DEP-01 to R-DEP-11 over `apps`, `packages`, `tools`                                |
| `pnpm deps:graph`       | Writes the dependency graph to `deps-graph.dot` (gitignored)                                                  |
| `pnpm dev:up`           | Starts `postgres` and `s3`, waits up to 90 s for health, creates the local bucket                             |
| `pnpm dev:down`         | `docker compose down` (volumes are kept)                                                                      |
| `pnpm dev:reset`        | Drops and recreates the local database and re-applies roles; refuses non-local targets                        |
| `pnpm run doctor`       | Environment checks with remediation hints; `--forge` adds Forge CLI version and login checks                  |
| `pnpm verify-flags`     | Scans `[VERIFY: SPK-nn]` flags and rewrites `docs/ADR/spikes/verify-register.yaml`; `--check` only checks     |
| `pnpm adr:lint`         | Validates ADR and spike front matter, the ADR index and the decision log                                      |
| `pnpm glossary:lint`    | Validates `docs/GLOSSARY.md` format, order and duplicates                                                     |
| `pnpm docs:check`       | Checks relative Markdown links; warns (errors from 20 Dec) on missing SRS §23 deliverables                    |
| `pnpm pr-refs`          | Checks PR title and `Refs:` line from `GITHUB_EVENT_PATH` (CI); skips when no PR event is present             |
| `pnpm gen:adr`          | `gen:adr "<title>"`: new ADR from the template with the next number                                           |
| `pnpm gen:spike`        | `gen:spike <nn> <slug>`: new spike report from the template                                                   |
| `pnpm gen:module`       | `gen:module <name>`: control-plane module `index.ts` for a name in the S00 §6 module list                     |
| `pnpm gen:migration`    | `gen:migration <module> <description>`: next numbered SQL migration file                                      |
| `pnpm db:check`         | Migration file naming and numbering (S01-DR-028 g); prints `MIGRATION_CI_PENDING_S02` until SQL lint lands    |
| `pnpm db:migrate`       | Applies pending migrations and installs Graphile Worker as `pos_migrator` (reads `.env.local`)                |
| `pnpm db:status`        | Lists migrations as `applied`, `pending`, `drifted` or `missing-file`                                         |
| `pnpm db:verify`        | Exits 3 if an applied migration changed or is missing                                                         |
| `pnpm forge:guards`     | `env`: no secret-like Forge variables; `scopes --base <manifest>`: added permissions need `scope-change`      |
| `pnpm contract-check`   | Runs registered provider suites (`-- <suite>` for one); prints `CONTRACT_CHECK_PENDING_IF46` until IF-46      |
| `pnpm forge <args>`     | The project's Forge CLI (dev dependency of `apps/forge`; there is no global `forge`), e.g. `pnpm forge login` |
| `pnpm forge:lint`       | `forge lint` in `apps/forge`                                                                                  |
| `pnpm forge:deploy:dev` | `forge deploy -e development --non-interactive` in `apps/forge`                                               |
| `pnpm forge:tunnel`     | `forge tunnel` in `apps/forge`                                                                                |
| `pnpm prepare`          | Runs `lefthook install` after `pnpm install` (failure is ignored)                                             |

## Environments

| Environment | Forge environment                 | Control plane                         | Status                        |
| ----------- | --------------------------------- | ------------------------------------- | ----------------------------- |
| local       | `forge tunnel` against a dev site | Local process + `docker-compose.yml`  | Available (no Forge loop yet) |
| dev         | `development`                     | Interim dev host (decision DL-001)    | Not provisioned               |
| staging     | `staging`                         | `staging` deployment                  | Not provisioned               |
| prod        | `production`                      | `prod` deployment (judge environment) | Not provisioned               |

## Documentation

| Document                                                                     | Purpose                                                      |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------ |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)                                 | Architecture overview, dependency rules, IF-02 round trip    |
| [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)                                   | Local setup, local stack, tests, Forge dev loop              |
| [CONTRIBUTING.md](CONTRIBUTING.md)                                           | Branching, commits, PRs, ADRs, verify flags, secrets         |
| [docs/GLOSSARY.md](docs/GLOSSARY.md)                                         | Terms and canonical identifiers                              |
| [docs/ADR/README.md](docs/ADR/README.md)                                     | ADR process and index                                        |
| [docs/ADR/decision-log.md](docs/ADR/decision-log.md)                         | Decision log (`D-nn`, `DL-nnn`, `PRG-DEC-nn`)                |
| [docs/ADR/spikes/](docs/ADR/spikes/)                                         | Phase 0 spike reports, platform constraints, verify register |
| [docs/security/THREAT-MODEL.md](docs/security/THREAT-MODEL.md)               | Threat model v0 (trust boundaries TB-01 to TB-12)            |
| [docs/security/DATA-CLASSIFICATION.md](docs/security/DATA-CLASSIFICATION.md) | Data classification v0 and `data-catalog.yaml`               |
| [docs/dev/test-estate.yaml](docs/dev/test-estate.yaml)                       | Atlassian test sites, users and groups (no secrets)          |

The specifications (S00 to S23) are kept outside this repository, in `plans/specs/` next to the repository folder, until S21 mirrors them into `docs/specs/`. The remaining SRS §23 documents are due by 20 December 2026; `pnpm docs:check` lists the ones still missing.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.

## License

Not decided. Repository visibility and license are open question OQ-01 (owner PM, due 18 December 2026). There is no LICENSE file yet.
