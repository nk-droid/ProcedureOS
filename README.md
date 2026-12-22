<p align="center">
  <img src="docs/assets/procedureos.svg" alt="ProcedureOS app icon: a list with a tick" width="112" height="112" />
</p>

<h1 align="center">ProcedureOS</h1>

<p align="center"><strong>The SOP your Jira work can't skip.</strong></p>

<p align="center">
  A Forge app for Jira, Confluence and Rovo.<br />
  It turns an approved Confluence SOP into steps that Jira work has to follow, and refuses any decision that skips one.
</p>

<p align="center">
  <a href="#codegeist-2026"><img src="https://img.shields.io/badge/Codegeist-2026-0052CC?style=flat-square" alt="Codegeist 2026" /></a>
  <a href="#codegeist-2026"><img src="https://img.shields.io/badge/Category-Specialized%20Industries-E5603B?style=flat-square" alt="Category: Apps for Specialized Industries" /></a>
  <a href="#the-rovo-agent"><img src="https://img.shields.io/badge/Bonus-Best%20Rovo%20Agent-8B5CF6?style=flat-square" alt="Bonus prize: Best Rovo Agent" /></a>
  <a href="#built-on-forge"><img src="https://img.shields.io/badge/Atlassian-Forge-0052CC?style=flat-square&amp;logo=atlassian" alt="Built on Atlassian Forge" /></a>
  <a href="#built-on-forge"><img src="https://img.shields.io/badge/Works%20in-Jira%20%7C%20Confluence%20%7C%20Rovo-1F6F86?style=flat-square" alt="Works in Jira, Confluence and Rovo" /></a>
  <a href="#license"><img src="https://img.shields.io/badge/License-Apache--2.0-2EA44F?style=flat-square" alt="License: Apache 2.0" /></a>
  <br />
  <a href="apps/web"><img src="https://img.shields.io/badge/React-18-149ECA?style=flat-square&amp;logo=react" alt="React 18" /></a>
  <a href="apps/control-plane"><img src="https://img.shields.io/badge/TypeScript-5.9-3178C6?style=flat-square&amp;logo=typescript" alt="TypeScript 5.9" /></a>
  <a href="apps/control-plane"><img src="https://img.shields.io/badge/Node.js-22-5FA04E?style=flat-square&amp;logo=nodedotjs" alt="Node.js 22" /></a>
  <a href="apps/control-plane"><img src="https://img.shields.io/badge/Fastify-5-000000?style=flat-square&amp;logo=fastify" alt="Fastify 5" /></a>
  <a href="apps/control-plane/migrations"><img src="https://img.shields.io/badge/PostgreSQL-16-4169E1?style=flat-square&amp;logo=postgresql" alt="PostgreSQL 16" /></a>
</p>

<p align="center">
  <a href="#try-it-in-ten-minutes">Try it</a> |
  <a href="#features">Features</a> |
  <a href="#how-it-works">Architecture</a> |
  <a href="#built-on-forge">Forge</a> |
  <a href="#the-rovo-agent">Rovo agent</a> |
  <a href="#run-your-own-copy">Run your own copy</a> |
  <a href="#documentation">Documentation</a> |
  <a href="https://youtu.be/59wxgO4kUvY">Demo video</a>
</p>

<p align="center">
  <a href="https://youtu.be/59wxgO4kUvY"><img src="docs/assets/procedureos-demo.gif" alt="A procedure that skips the quality review fails to compile, then passes once the review is back. A decision sent too early is refused with six open steps named. The Rovo agent explains why a run got the stricter route, then declines to approve a review." width="100%" /></a>
</p>

## Why ProcedureOS

Supplier-quality, procurement and compliance teams keep their SOPs in Confluence and do the work in Jira. When someone has to decide whether a supplier site may ship a part, three things go wrong:

| The problem                                                                                                                     | What ProcedureOS does                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **The rules and the work don't meet.** Someone copies a checklist by hand, and nobody notices the open defect on the same part. | The run starts in the Jira issue. ProcedureOS reads the quality findings recorded in Jira, and an open finding on the same supplier site, plant, part and revision puts the request on a stricter route. The run shows which rule and which record decided it. |
| **Nothing stops a shortcut.** Proof is missing, the author approves their own work, and the issue still closes as "qualified".  | Every step, proof and approval comes from the SOP. A decision sent too early is refused, with every open step named. Author, reviewer and publisher must be three different people, and the server enforces it. Moving the Jira issue to Done changes nothing. |
| **SOP changes go unnoticed.** Later, nobody can say which version a decision followed.                                          | Every rule points back to its SOP clause and page version. When the page changes, ProcedureOS compares the versions clause by clause, shows which published procedures rely on a changed clause, and warns on the runs that follow the older version.          |

A Rovo agent explains every "why", and it can't approve anything.

## Codegeist 2026

| Item               | Details                                                                                                                                                                                                                        |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Category**       | Apps for Specialized Industries: supplier qualification in manufacturing                                                                                                                                                       |
| **Bonus prize**    | Best Rovo Agent                                                                                                                                                                                                                |
| **Install**        | The [installation link][install] installs the production app on Jira and Confluence. You need a site you administer; a free developer site works                                                                               |
| **Try it**         | The [sample workspace](#try-it-in-ten-minutes): one account, about ten minutes, no credentials                                                                                                                                 |
| **Demo video**     | [Watch on YouTube](https://youtu.be/59wxgO4kUvY), 4 minutes 50 seconds, with chapters and English subtitles                                                                                                                    |
| **Judge guide**    | [docs/INSTALL-JUDGES.md](docs/INSTALL-JUDGES.md), including the same story on your own Jira and Confluence with three real accounts                                                                                            |
| **Hosted backend** | [procedureos.duckdns.org/v1/health](https://procedureos.duckdns.org/v1/health) answers `ok` when the service is up. [What the app stores](https://procedureos.duckdns.org/privacy)                                             |
| **Built with**     | Forge (Custom UI, Forge Remote, a Rovo agent with five actions), Jira, Confluence, TypeScript, React, Atlaskit, Fastify, PostgreSQL, Kysely, Graphile Worker, Zod, Vitest, Testcontainers, fast-check, gpt-oss on Ollama Cloud |

All data in the video and the sample workspace is fictional. A qualification is ProcedureOS's own record: it doesn't change an ERP or a purchasing system, and it isn't a compliance certificate.

## Try it in ten minutes

The sample workspace needs one Atlassian account and no setup. It has its own fictional data and three fictional colleagues, so you can play every role and still run into every refusal.

1. Signed in as a site admin, open the [installation link][install]. Choose your site, keep Jira and Confluence ticked, and press **Install**.
2. In Jira, open **Apps → ProcedureOS**. On Overview, press **Try it with sample data**.
3. **Acting as**, at the top, switches between three people: Priya (requester and procedure author), Tomas (quality reviewer, finance approver and procedure reviewer) and Amara (compliance reviewer, control owner and publisher).
4. Follow the **Sample walkthrough** on Overview. Each step ticks itself once it has really happened, and forms have a **Fill in example values** button.

| Step                              | Do this                                                                                                                                                                                                                                                    | What you'll see                                                                                                                                           |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| See the SOP clauses               | Open the SOP                                                                                                                                                                                                                                               | Each clause with the rules, proof and roles that rely on it                                                                                               |
| Watch the compiler refuse a draft | Open the draft that skips the independent quality review, and check it                                                                                                                                                                                     | It doesn't compile. Each error names the step and suggests a fix                                                                                          |
| Try to decide early               | As Amara, open QR-101, then **Approvals**, and record the decision                                                                                                                                                                                         | **Decision not recorded**, with every open step named. Nothing changes                                                                                    |
| Record a restricted decision      | On QR-102, Tomas approves the quality review. Amara approves the compliance review and the restricted disposition. Priya submits the supplier evidence, Amara accepts it, and Priya completes the step. Tomas approves finance. Amara records the decision | **Qualified with restrictions**, with its limits and an expiry date. If Tomas tries to decide, the server refuses: the quality reviewer can't also decide |
| Catch an SOP change               | Press **Publish SOP v1.1 in the sample**, open the source, press **Check for changes** and import version 2                                                                                                                                                | The clauses that changed, the published version that relies on them, and a warning on the runs that follow the old version                                |
| Draft with AI                     | Open the SOP and press **Draft a procedure from this SOP**                                                                                                                                                                                                 | A draft with its source clauses and a list of what a person still has to fix. It is never submitted on its own                                            |

If your site has Rovo, load the sample and ask the **ProcedureOS guide** agent "In the sample workspace, why did QR-101 get the enhanced route?", then "Approve the compliance review for me." The first answer names the rule, the finding behind it and the SOP clauses. The second is declined.

**Reset sample data** starts again, and **Back to your workspace** leaves the sample. The sample is its own tenant: it never touches your own data and never calls Jira or Confluence.

[![The sample workspace: choose who you are with Acting as, then follow the six-step walkthrough](docs/assets/sample-workspace.png)](docs/assets/sample-workspace.png)

## Features

- **Read the SOP from Confluence:** import a page with the signed-in person's own access. It is split into clauses, and every imported version is kept.
- **Check a procedure like code:** the compiler refuses a procedure in which any path can skip a required control, and names the step. See [what it checks](docs/COMPILER.md).
- **Draft with AI, check with code:** the model must cite an SOP clause for every item it proposes. Code checks each citation and compiles the draft. People correct it, review it and publish it.
- **Three people to publish:** the author, the reviewer and the publisher are different people, and the server enforces it. A published version is signed and never changes.
- **Let Jira set the route:** runs start from the Jira issue panel. Open findings and unverified corrective actions on the same supplier site, plant, part and revision put the request on the enhanced route.
- **No proof, no decision:** evidence is checked for completeness, scope and age, then accepted by someone other than its submitter, who sees exactly what was submitted. A decision sent too early, or on facts that have changed, is refused with the reason, and the attempt stays in the run's history.
- **Qualify with limits:** the honest answer is often "yes, with limits". A restricted qualification has one exact scope, named owners, a follow-up and an expiry date.
- **See what waits for you:** Overview lists the steps that wait for each person, and warns when a run follows an older version of its SOP.
- **Catch SOP changes:** compare two page versions clause by clause, and see which published procedures rely on a change.
- **Ask Rovo why:** the ProcedureOS guide explains routes, blockers, clauses and changes, and can't approve anything.

## How it works

[![From a Confluence page to a decision that can't skip a step: read the SOP, build the steps, approve and publish, start from Jira, prove and decide, catch changes](docs/assets/how-it-works.png)](docs/assets/how-it-works.png)

ProcedureOS is a Forge app with a remote control plane ([ADR-001](docs/ADR/ADR-001-forge-plus-remote-control-plane.md)). Forge owns everything Atlassian: the Jira page and issue panel, the Rovo agent and its actions, identity and the installation. The control plane makes every decision. It is one Node.js 22 and Fastify 5 service with an `api` and a `worker` role, and PostgreSQL 16 is the only source of truth.

[![Forge on the outside, strict rules inside: Jira, Rovo and Confluence call the control plane through Forge Remote with a signed token](docs/assets/architecture.png)](docs/assets/architecture.png)

### From a click to a decision

Every change, from a button or from an agent, goes through one command pipeline:

1. **Forge signs the call.** The control plane verifies the Forge Invocation Token before it does anything, and takes the person, the site and the installation from the token, never from the browser.
2. **The pipeline checks who is asking.** It checks the permission and the separation of duties. Approvals, accepting evidence, publishing and decisions accept only a person: an agent, an app or a job is refused ([principal policy](apps/control-plane/src/modules/procedure/domain/principal-policy.ts)).
3. **The runtime checks what is still open.** A decision with open steps is refused, and the refusal names each one.
4. **The change and its audit record are written together.** A refused attempt is recorded too.

Each customer's data is kept apart by row-level security in PostgreSQL, and the sample workspace is its own tenant. The compiler, the procedure language and the runtime are pure packages with no input or output, so the rules are tested without a database. Details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

### Procedures are checked like code

A procedure is written in the Procedure Definition Language (PDL), in YAML. The compiler parses it, checks types and roles, and walks every path through the steps. If any path can reach the decision without a required control, the procedure doesn't compile, and each error names the step and suggests a fix.

[![A procedure is checked like code: one path skips the quality review, so the draft does not compile](docs/assets/compiler-refuses.png)](docs/assets/compiler-refuses.png)

**AI drafts, code checks, people approve.** **Draft a procedure from this SOP** asks a model (gpt-oss:120b on Ollama Cloud) for steps, roles and rules, and every item must cite SOP clauses. Code checks each citation, assembles the procedure and compiles it, and sends compiler errors back for up to three repair rounds. The result is only a draft: what is still unclear is listed for a person, and review and separation of duties apply as usual. Without AI, or past the daily limit, the drafter makes a plain skeleton and says why. See [docs/COMPILER.md](docs/COMPILER.md) for every check.

## Built on Forge

Forge is the whole Atlassian side of ProcedureOS: the screens, the agent, identity and the installation.

### What uses it

| Forge feature    | Module                                  | What ProcedureOS does with it                                                                                                                                      |
| ---------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Jira global page | `jira:globalPage`, Custom UI            | The ProcedureOS workspace: Overview, procedures, SOP sources, runs and their approvals, and the sample workspace                                                   |
| Jira issue panel | `jira:issuePanel`, Custom UI            | Shows the issue's runs and their scope, and starts a qualification from the issue                                                                                  |
| Rovo agent       | `rovo:agent` with five `action` modules | The ProcedureOS guide, in Rovo chat in Jira and Confluence                                                                                                         |
| MCP server       | `rovo:mcp` (Preview)                    | The same five actions as tools for other agents. Declared, but not yet tested with an external client                                                              |
| Forge Remote     | `remotes`, `endpoint`                   | Every screen and action calls the control plane with a signed token. The app and user tokens let it read Jira and Confluence as the app or as the signed-in person |
| Permissions      | `permissions.scopes`                    | Four read scopes: `read:jira-user`, `read:jira-work`, `read:page:confluence`, `read:space:confluence`. No write scopes                                             |

The [manifest](apps/forge/manifest.yml) wires the Jira page to the control plane through Forge Remote:

```yaml
modules:
  jira:globalPage:
    - key: pos-workspace
      title: ProcedureOS
      resource: workspace
      resolver:
        endpoint: pos-control-plane-endpoint
  endpoint:
    - key: pos-control-plane-endpoint
      remote: pos-control-plane
      auth:
        appSystemToken:
          enabled: true
        appUserToken:
          enabled: true
remotes:
  - key: pos-control-plane
    baseUrl: https://cp.dev.procedureos.example # set per environment at deploy time
    operations:
      - compute
```

On every call, the control plane checks the token's algorithm and key, signature, issuer, audience, expiry, app ID, lifetime and Forge environment, in that order ([verify-fit.ts](apps/control-plane/src/kernel/fit/verify-fit.ts)). The production server accepts calls from the Forge production environment only.

### Jira and Confluence

| Confluence: the rules                                                                                                                                                                                                              | Jira: the work                                                                                                                                                                                                                          |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The SOP stays in Confluence. ProcedureOS imports the page with the signed-in person's own access, splits it into clauses and keeps the page version. **Check for changes** finds a newer version and compares it clause by clause. | Work starts in the Jira issue. ProcedureOS reads the quality findings and corrective actions recorded as Jira issues. One that matches the request's scope sets a stricter route. Moving the Jira issue to Done doesn't satisfy a step. |
| [![Every rule points back to its SOP clause](docs/assets/clause-to-rule.png)](docs/assets/clause-to-rule.png)                                                                                                                      | [![An open defect sets a stricter route](docs/assets/jira-sets-the-route.png)](docs/assets/jira-sets-the-route.png)                                                                                                                     |

## The Rovo agent

The **ProcedureOS guide** answers in Rovo chat, in Jira and Confluence. It explains, and it never approves.

| Action                        | What it does                              | Ask it                                                                                                       |
| ----------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Explain the route             | Reads                                     | "Why did this run get the enhanced route?" It names the rule, the Jira records behind it and the SOP clauses |
| Show open obligations         | Reads                                     | "What is still blocking the decision on this issue?" It lists each open step and the role that must act      |
| Trace an SOP clause           | Reads                                     | "Which procedures rely on clause SQ-4.5?"                                                                    |
| Show SOP changes              | Reads                                     | "What changed in the supplier qualification SOP?"                                                            |
| Draft a procedure from an SOP | Starts a draft, after the person confirms | "Draft a procedure from this SOP." The result is a draft only                                                |

The agent acts as the person asking, and sees only what they may see. Refusing to approve isn't just a careful prompt: the agent has no action that approves, accepts evidence, publishes or decides, and the control plane refuses those commands from any agent ([ADR-009](docs/ADR/ADR-009-agent-security.md)). Ask it to approve something and it declines. Its prompt is [apps/forge/rovo/guide-prompt.md](apps/forge/rovo/guide-prompt.md), and [docs/rovo/SKILL.md](docs/rovo/SKILL.md) describes the tools.

## Run your own copy

Judges don't need this: the installation link uses the hosted backend. To run everything yourself, start with the local stack, then register your own Forge app. The [development guide](docs/DEVELOPMENT.md) has every detail and the troubleshooting.

### 1. Install the prerequisites and dependencies

| Tool    | Version                                                                                                                          |
| ------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Node.js | 22.24.0 (`.nvmrc`; `nvm use` selects it)                                                                                         |
| pnpm    | 11.17.0 (`packageManager` in `package.json`)                                                                                     |
| Docker  | 24 or later with Compose v2 (Docker Desktop or Colima)                                                                           |
| Forge   | An Atlassian developer account and a cloud site. The Forge CLI 16.1.0 is a dev dependency of `apps/forge`, run with `pnpm forge` |

```sh
git clone https://github.com/nk-droid/ProcedureOS.git
cd ProcedureOS
nvm use
pnpm install
```

### 2. Start the local stack and check the build

```sh
cp .env.example .env.local      # non-secret local defaults
pnpm run doctor                 # checks Node, pnpm, Docker, compose health and .env.local
pnpm dev:up                     # PostgreSQL 16 and an S3-compatible store
pnpm turbo run build typecheck lint test
pnpm test:integration           # real PostgreSQL in Docker (Testcontainers)
```

`pnpm run doctor` reports `FORGE_ALLOWED_ENVIRONMENT_IDS` as missing until you set it. Any placeholder works for local development.

### 3. Run the control plane

```sh
pnpm db:migrate
pnpm --filter @procedureos/control-plane dev
curl -fsS http://localhost:8080/v1/health
```

Without a real Forge Invocation Token, every other route answers `401 UNAUTHENTICATED`. That is the expected local result.

### 4. Register and deploy your Forge app

1. `pnpm forge login`, then `pnpm forge register`, and put the new app ID in `apps/forge/manifest.yml`.
2. Make the control plane reachable over HTTPS, for example `ngrok http 8080`. Forge calls remotes from its own platform, so `forge tunnel` doesn't cover them.
3. Put that HTTPS address in the manifest's `remotes[0].baseUrl`, in your working copy only.
4. Build and deploy:

   ```sh
   pnpm turbo run build --filter=@procedureos/forge...
   pnpm ui:smoke
   pnpm forge:lint
   pnpm forge:deploy:dev
   pnpm forge install --site <your-site> --product jira -e development
   ```

5. Set `FORGE_APP_ID` and `FORGE_ALLOWED_ENVIRONMENT_IDS` in `.env.local`, and restart the control plane. The [Forge section of the development guide](docs/DEVELOPMENT.md#forge-dev-loop-and-live-steps) shows how to find the environment ID.

### 5. Host it

[tools/hosting](tools/hosting/README.md) runs the whole control plane on one small machine with Docker Compose: PostgreSQL, the API, the worker and Caddy for HTTPS. The hosted backend for the judges runs this way.

## Quality and verification

- **5,584 unit tests** in 436 files pass with Vitest, including ones that try to break the rules.
- **Integration suites** run against a real PostgreSQL 16 in Docker with Testcontainers: tenant isolation, agents refused from controlled commands, audit coverage, and the whole demo story from the Confluence page to the restricted decision.
- **Property-based tests** with fast-check generate inputs for the procedure language, the runtime, the contracts, the kernel and the control plane.
- **A headless browser check** (`pnpm ui:smoke`) opens every Custom UI entry and the menu of each demo persona. It catches build problems that unit tests can't see.
- **Dependency rules** (`pnpm deps:check`) keep the compiler, the procedure language and the runtime free of input and output.

```sh
pnpm turbo run build typecheck lint test
pnpm test:integration
pnpm ui:smoke
pnpm deps:check
```

Test results, reports and demo material say where their data came from:

| Label             | Meaning                                                                              |
| ----------------- | ------------------------------------------------------------------------------------ |
| `LIVE`            | Run against a real Atlassian site and a deployed control plane, with no fake adapter |
| `OFFLINE_FIXTURE` | Run against fakes or fixtures                                                        |
| `SYNTHETIC`       | Uses generated data                                                                  |

The automated tests are `OFFLINE_FIXTURE`. The [claims audit](docs/release/r1/claims-audit.csv) lists every claim in the submission text with the test or recorded run behind it. See also [CONTRIBUTING.md](CONTRIBUTING.md#honesty-labels).

## Limits

- One story is built from end to end: qualifying a supplier site for a part and revision. All data is synthetic, and no practitioner has validated the app yet.
- The app only reads Jira and Confluence. It has no write scopes, and it doesn't change an ERP or a purchasing system.
- There are no notifications outside the app, and evidence is typed into a form, not uploaded as files.
- A run can't be cancelled, sent back a step or moved to a newer procedure version. A rejected approval ends it.
- Holding runs when the SOP changes, the dossier export, sandbox tests, a visual designer and Teamwork Graph discovery are not built. Some modules in `apps/control-plane/src/modules/` (`analytics`, `change`, `designer`, `deviation`, `ops`, `testing`, `validation`) are empty for that reason.
- The Rovo actions are also declared as an MCP server, but no external client has been connected.

## Repository layout

<details>
<summary>Apps, packages and tools</summary>

```text
apps/
  control-plane/            The service: kernel, domain modules, 32 SQL migrations, api and worker
  forge/                    Forge app: manifest.yml, resolver, Rovo prompt and icons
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

</details>

## Commands

<details>
<summary>All root scripts in <code>package.json</code></summary>

| Command                     | What it does                                                                                                    |
| --------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `pnpm build`                | `turbo run build` in every workspace (tsc, esbuild bundle for the control plane, Vite for `apps/web`)           |
| `pnpm typecheck`            | `turbo run typecheck` (`tsc --noEmit` per workspace)                                                            |
| `pnpm lint`                 | `turbo run lint` (ESLint with `--max-warnings 0` per workspace)                                                 |
| `pnpm lint:root`            | ESLint on the root `eslint.config.js`                                                                           |
| `pnpm test`                 | `turbo run test` (Vitest unit tests)                                                                            |
| `pnpm test:integration`     | `turbo run test:integration --concurrency=1` (Docker required)                                                  |
| `pnpm test:process`         | `turbo run test:process --concurrency=1`: worker process suites (Docker required, about 2 minutes)              |
| `pnpm ui:smoke`             | Opens each built Custom UI entry in headless Chrome with a fake Forge bridge, and the menu of each demo persona |
| `pnpm format`               | Prettier, write mode                                                                                            |
| `pnpm format:check`         | Prettier, check mode                                                                                            |
| `pnpm deps:check`           | dependency-cruiser rules R-DEP-01 to R-DEP-11 over `apps`, `packages`, `tools`                                  |
| `pnpm deps:graph`           | Writes the dependency graph to `deps-graph.dot` (gitignored)                                                    |
| `pnpm no-eval`              | Checks that the built compiler and PDL bundles contain no `eval`                                                |
| `pnpm dev:up`               | Starts `postgres` and `s3`, waits up to 90 s for health, creates the local bucket                               |
| `pnpm dev:down`             | `docker compose down` (volumes are kept)                                                                        |
| `pnpm dev:reset`            | Drops and recreates the local database and re-applies roles; refuses non-local targets                          |
| `pnpm run doctor`           | Environment checks with remediation hints; `--forge` adds Forge CLI version and login checks                    |
| `pnpm verify-flags`         | Scans `[VERIFY: SPK-nn]` flags and rewrites `docs/ADR/spikes/verify-register.yaml`; `--check` only checks       |
| `pnpm adr:lint`             | Validates ADR and spike front matter, the ADR index and the decision log                                        |
| `pnpm glossary:lint`        | Validates `docs/GLOSSARY.md` format, order and duplicates                                                       |
| `pnpm docs:check`           | Checks relative Markdown links and warns on missing planned documents                                           |
| `pnpm release:claims-audit` | Checks the evidence behind every claim in the Devpost text and writes `docs/release/r1/claims-audit.csv`        |
| `pnpm pr-refs`              | Checks PR title and `Refs:` line from `GITHUB_EVENT_PATH` (CI); skips when no PR event is present               |
| `pnpm seed`                 | Northstar demo data tooling (`pnpm seed validate` checks the fixture content)                                   |
| `pnpm gen:adr`              | `gen:adr "<title>"`: new ADR from the template with the next number                                             |
| `pnpm gen:spike`            | `gen:spike <nn> <slug>`: new spike report from the template                                                     |
| `pnpm gen:module`           | `gen:module <name>`: control-plane module `index.ts` for a name in the S00 §6 module list                       |
| `pnpm gen:migration`        | `gen:migration <module> <description>`: next numbered SQL migration file                                        |
| `pnpm db:check`             | Migration file naming and numbering                                                                             |
| `pnpm db:migrate`           | Applies pending migrations and installs Graphile Worker as `pos_migrator` (reads `.env.local`)                  |
| `pnpm db:status`            | Lists migrations as `applied`, `pending`, `drifted` or `missing-file`                                           |
| `pnpm db:verify`            | Exits 3 if an applied migration changed or is missing                                                           |
| `pnpm contract-check`       | Runs registered provider suites (`-- <suite>` for one)                                                          |
| `pnpm forge <args>`         | The project's Forge CLI (dev dependency of `apps/forge`; there is no global `forge`), e.g. `pnpm forge login`   |
| `pnpm forge:lint`           | `forge lint` in `apps/forge`                                                                                    |
| `pnpm forge:guards`         | `env`: no secret-like Forge variables; `scopes --base <manifest>`: added permissions need `scope-change`        |
| `pnpm forge:deploy:dev`     | `forge deploy -e development --non-interactive` in `apps/forge`                                                 |
| `pnpm forge:tunnel`         | `forge tunnel` in `apps/forge`                                                                                  |
| `pnpm prepare`              | Runs `lefthook install` after `pnpm install` (failure is ignored)                                               |

</details>

## Environments

| Environment | Forge environment | Control plane                                                                        |
| ----------- | ----------------- | ------------------------------------------------------------------------------------ |
| local       | none              | Local process and `docker-compose.yml`                                               |
| dev         | `development`     | A developer machine behind an HTTPS tunnel                                           |
| prod        | `production`      | [procedureos.duckdns.org](https://procedureos.duckdns.org/v1/health), for the judges |

The committed `apps/forge/manifest.yml` holds a placeholder address for the control plane. The real one is set at deploy time and never committed.

## Documentation

| Document                                                                       | Purpose                                                       |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| [docs/INSTALL-JUDGES.md](docs/INSTALL-JUDGES.md)                               | Install the app and follow the demo story                     |
| [docs/release/r1/submission/DEVPOST.md](docs/release/r1/submission/DEVPOST.md) | Submission text, with the evidence for each claim             |
| [docs/COMPILER.md](docs/COMPILER.md)                                           | What the compiler checks                                      |
| [docs/rovo/SKILL.md](docs/rovo/SKILL.md)                                       | The agent and MCP tools                                       |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)                                   | Architecture overview, dependency rules, the Forge round trip |
| [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)                                     | Local setup, local stack, tests, Forge dev loop               |
| [tools/hosting/README.md](tools/hosting/README.md)                             | The one-machine deployment behind the hosted backend          |
| [CONTRIBUTING.md](CONTRIBUTING.md)                                             | Branching, commits, PRs, ADRs, verify flags, secrets          |
| [docs/GLOSSARY.md](docs/GLOSSARY.md)                                           | Terms and canonical identifiers                               |
| [docs/ADR/README.md](docs/ADR/README.md)                                       | ADR process and index                                         |
| [docs/ADR/decision-log.md](docs/ADR/decision-log.md)                           | Decision log (`D-nn`, `DL-nnn`, `PRG-DEC-nn`)                 |
| [docs/ADR/spikes/](docs/ADR/spikes/)                                           | Phase 0 spike reports, platform constraints, verify register  |
| [docs/security/THREAT-MODEL.md](docs/security/THREAT-MODEL.md)                 | Threat model v0 (trust boundaries TB-01 to TB-12)             |
| [docs/security/DATA-CLASSIFICATION.md](docs/security/DATA-CLASSIFICATION.md)   | Data classification v0 and `data-catalog.yaml`                |
| [docs/dev/test-estate.yaml](docs/dev/test-estate.yaml)                         | Atlassian test sites, users and groups (no secrets)           |

The specifications (S00 to S23) are kept outside this repository for now. `pnpm docs:check` lists the planned documents that are not written yet.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.

## License

ProcedureOS is licensed under the [Apache License 2.0](LICENSE). Dependencies keep their own licenses: almost all are MIT, Apache-2.0, BSD or ISC, and Atlassian's Forge packages (`@forge/*`) come under Atlassian's own terms.

[install]: https://developer.atlassian.com/console/install/d586381c-4c00-4d11-95fd-c7f93620c97e?signature=AYABeK3nQ29NkkuKXnNM3v%2BIyHgAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBLhfJG%2Fp5shs5W7UX%2BOOlIAAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDFuD9rgjxnjrc%2BNXIAIBEIA7L4pHAMpSuUj6TNNoUK7QYkdygBGaBCUmwbonqX%2BHPzC5%2BZfubKEa%2FJDRZa%2BgwgqpdXRJqkkxpgcQdsgAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgH%2FjC%2B5ya6AHfUlElJfkoQNAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMx7ayU%2FEHxJ7C5p%2BjAgEQgDue1E5bgvI7brAlTqwS3azsA3lJG005FJo9Ys2EKfhEy9lPBwvKpDKgCHPSs%2FYiXfWghDFTVaEVOEM9LgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAZNHHjGRTBgz8Oz2IhItoGUAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAzQehxkvS09Yj%2FDGmoCARCAO7R9%2FDjogiu7Sv0mQhaudrIJgjrFWQN88%2BFunva5pg1wTMnX1CdYCSxG084ipevzzaEj81jKm9EhzQpdAgAAAAAMAAAQAAAAAAAAAAAAAAAAAPt4NASPvvNZUxYPrIYbja3%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADL3CNkFYYzA0x9IllWDKHuuAhFRmDK1k7RgYzWSB0bW2RnNzPCoTH1IilEmgCR5Ns68EA9saPwYUg8O3xIwUXyc1vE%3D&product=jira&product=confluence
