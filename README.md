# ProcedureOS

ProcedureOS turns an approved Confluence procedure into controlled work in Jira. It is an Atlassian Forge app for supplier-quality, procurement and compliance teams.

A team writes its procedure in Confluence and does the work in Jira, and nothing connects the two when someone decides whether a supplier is safe to use. ProcedureOS connects them: the procedure is checked like code before anyone can follow it, each Jira request runs through it step by step, and the final decision is refused until the evidence and approvals it requires are in.

## Try it

The quickest way is the sample workspace. It needs one account and about ten minutes, and no Jira project, Confluence page or other people.

1. Install the app with the link in the [judge guide](docs/INSTALL-JUDGES.md#3-install-path-a) and open **Apps → ProcedureOS** in Jira.
2. On Overview, choose **Try it with sample data**.
3. Follow the **Sample walkthrough** on the same page. The **Acting as** menu switches between three fictional people, so you can do every part yourself.

The [judge guide](docs/INSTALL-JUDGES.md) also covers the same story on your own Jira and Confluence, with three real accounts.

## What works today

| Area                 | What it does                                                                                                                                                                                                                             |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sources              | Imports a Confluence page, splits it into clauses and keeps each imported version. Checks the page for changes and compares two versions clause by clause                                                                                |
| AI drafting          | Drafts a procedure from the SOP. Every proposed item must cite a clause; code checks the citations and compiles the result. The author corrects the draft in the app                                                                     |
| Compiler             | Refuses a procedure in which a required control can be skipped, and names the problem and the step                                                                                                                                       |
| Review and publish   | The author, the reviewer and the publisher are different people, and the server enforces it. A published version never changes                                                                                                           |
| Runs                 | Started from a Jira issue. Open quality findings on the same supplier site, part and revision decide the route; the trace shows which rule and which record decided it                                                                   |
| Evidence, approvals  | Submitted by one person and accepted by another, who sees exactly what was submitted before deciding. A decision sent too early, or on facts that have changed, is refused with the reason, and the attempt is kept in the run's history |
| Overview             | Shows each person the open runs that wait for them, and warns when a run follows an older version of its SOP                                                                                                                             |
| Qualification record | The result, with its restrictions and expiry date. It is an internal record of ProcedureOS                                                                                                                                               |
| Rovo agent           | Explains a route, what blocks a decision, where a clause is used and what changed in the SOP. It has no action that approves anything, and the server refuses agents that try                                                            |
| Sample workspace     | A separate tenant with synthetic data, three fictional people and a walkthrough that ticks itself off from what really happened                                                                                                          |

## Limits

- One story is built from end to end: qualifying a supplier site for a part and revision. All data is synthetic, and no practitioner has validated the app yet.
- The app only reads Jira and Confluence. It has no write scopes, and it does not change an ERP or a purchasing system.
- There are no notifications outside the app, and evidence is typed into a form, not uploaded as files.
- A run cannot be cancelled, sent back a step or moved to a newer procedure version. A rejected approval ends it.
- Holding runs when the SOP changes, the dossier export, sandbox tests, a visual designer and Teamwork Graph discovery are not built. Some modules in `apps/control-plane/src/modules/` (`analytics`, `change`, `designer`, `deviation`, `ops`, `testing`, `validation`) are empty for that reason.
- The same actions as the Rovo agent are declared as an MCP server, but no external client has been connected.

## Evidence labels

Test results, reports and demo artifacts state where their data came from:

| Label             | Meaning                                                                              |
| ----------------- | ------------------------------------------------------------------------------------ |
| `LIVE`            | Run against a real Atlassian site and a deployed control plane, with no fake adapter |
| `OFFLINE_FIXTURE` | Run against fakes or fixtures                                                        |
| `SYNTHETIC`       | Uses generated data                                                                  |

The automated tests are `OFFLINE_FIXTURE`. The [claims audit](docs/release/r1/claims-audit.csv) lists the claims in the submission text with the test or recorded run behind each one. See also [CONTRIBUTING.md](CONTRIBUTING.md#honesty-labels).

## Architecture in brief

A Forge app and a remote control plane ([ADR-001](docs/ADR/ADR-001-forge-plus-remote-control-plane.md)).

- **Forge** owns the Atlassian side: the Jira global page and issue panel (Custom UI), the Rovo agent and its actions, identity and the installation.
- **The control plane** owns the decisions: one Node.js 22 / Fastify 5 service with `api` and `worker` roles, and PostgreSQL 16 as the only authoritative store. Tenants are separated by row-level security. Every change goes through one command pipeline that checks permission and separation of duties and writes an audit record.
- **Every call** from Forge carries a signed token that the control plane verifies before it accepts the request. The browser is never trusted for identity, permission or state.
- **The compiler, the procedure language and the runtime** are pure packages with no input or output, so they are tested without a database.

Details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Repository layout

```text
apps/
  control-plane/            The service: kernel, domain modules, 32 SQL migrations, api and worker
  forge/                    Forge app: manifest.yml, resolver, Rovo action handlers
  web/                      Custom UI (React 18, Vite): global page and issue panel
packages/
  contracts/                Commands, queries, events, error catalog, ID formats (pure)
  pdl/                      Procedure Definition Language: parser and schema (pure)
  compiler/                 Type and control checks, semantic comparison (pure)
  runtime-core/             Run state machine and decision rules (pure)
  kernel/                   Command and query buses, database access, jobs, outbox, audit
  atlassian-gateway/        Reads Jira and Confluence, with fixtures for tests
  industry-manufacturing/   Supplier qualification: rules, evidence contracts, sample SOP
  extension-sdk/            Interfaces an industry package implements
  ui-kit/                   Design tokens and shared components
  test-kit/                 Test helpers
tools/
  dev/                      Local stack, doctor, generators, documentation checks
  seed/                     Demo data
  hosting/                  Scripts and configuration for the hosted service
  contract-check/ spikes/ traceability/
docs/                       Guides, architecture, decision records, security, submission text
docker-compose.yml          Local PostgreSQL 16 and S3-compatible storage
```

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

`pnpm forge <args>` runs the pinned Forge CLI. To run your own copy of the app you register it under your own Atlassian account, point the manifest's remote at your control plane over HTTPS, then deploy and install it. The steps are in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md#forge-dev-loop-and-live-steps).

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

| Environment | Forge environment | Control plane                                                                        |
| ----------- | ----------------- | ------------------------------------------------------------------------------------ |
| local       | none              | Local process and `docker-compose.yml`                                               |
| dev         | `development`     | A developer machine behind an HTTPS tunnel                                           |
| prod        | `production`      | [procedureos.duckdns.org](https://procedureos.duckdns.org/v1/health), for the judges |

The committed `apps/forge/manifest.yml` holds a placeholder address for the control plane. The real one is set at deploy time and never committed.

## Documentation

| Document                                                                       | Purpose                                                      |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| [docs/INSTALL-JUDGES.md](docs/INSTALL-JUDGES.md)                               | Install the app and follow the demo story                    |
| [docs/release/r1/submission/DEVPOST.md](docs/release/r1/submission/DEVPOST.md) | Submission text, with the evidence for each claim            |
| [docs/COMPILER.md](docs/COMPILER.md)                                           | What the compiler checks                                     |
| [docs/rovo/SKILL.md](docs/rovo/SKILL.md)                                       | The agent and MCP tools                                      |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)                                   | Architecture overview, dependency rules, IF-02 round trip    |
| [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)                                     | Local setup, local stack, tests, Forge dev loop              |
| [CONTRIBUTING.md](CONTRIBUTING.md)                                             | Branching, commits, PRs, ADRs, verify flags, secrets         |
| [docs/GLOSSARY.md](docs/GLOSSARY.md)                                           | Terms and canonical identifiers                              |
| [docs/ADR/README.md](docs/ADR/README.md)                                       | ADR process and index                                        |
| [docs/ADR/decision-log.md](docs/ADR/decision-log.md)                           | Decision log (`D-nn`, `DL-nnn`, `PRG-DEC-nn`)                |
| [docs/ADR/spikes/](docs/ADR/spikes/)                                           | Phase 0 spike reports, platform constraints, verify register |
| [docs/security/THREAT-MODEL.md](docs/security/THREAT-MODEL.md)                 | Threat model v0 (trust boundaries TB-01 to TB-12)            |
| [docs/security/DATA-CLASSIFICATION.md](docs/security/DATA-CLASSIFICATION.md)   | Data classification v0 and `data-catalog.yaml`               |
| [docs/dev/test-estate.yaml](docs/dev/test-estate.yaml)                         | Atlassian test sites, users and groups (no secrets)          |

The specifications (S00 to S23) are kept outside this repository, in `plans/specs/` next to the repository folder, until S21 mirrors them into `docs/specs/`. `pnpm docs:check` lists the planned documents that are not written yet.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.

## License

Not decided. Repository visibility and license are open question OQ-01 (owner PM, due 18 December 2026). There is no LICENSE file yet.
