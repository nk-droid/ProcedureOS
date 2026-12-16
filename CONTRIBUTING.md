# Contributing to ProcedureOS

This guide covers how changes reach `main`. Set up your machine first with [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md). Terms are defined in [docs/GLOSSARY.md](docs/GLOSSARY.md).

Several of the controls below are specified but not yet active: the CI workflow (`.github/workflows/ci.yml`, task T01-006), branch protection (T01-008) and the pre-commit hooks. Until they exist, run the local equivalents listed under [Required checks](#required-checks) before you ask for review.

## Branching

- Trunk-based development on `main` (S01-DR-023). `main` is protected: no direct pushes, no force pushes, linear history, required checks, and at least one approving review. Changes to the `CODEOWNERS` groups `contracts`, `kernel`, `migrations`, `manifest` and `.github` need two approving reviews (see [.github/CODEOWNERS](.github/CODEOWNERS)).
- Branch names: `<type>/<task-id>-<slug>`, for example `feat/T02-014-outbox-publisher`. `<type>` is one of the commit types below.
- Keep branches short-lived: two days at most in R1.
- Pull requests are squash-merged. The PR title becomes the commit subject.

## Commits and PR titles

Commits on a branch are small and focused: one logical change, usually one to five files, committed once its tests pass. The subject is one short lowercase line in the past tense, with no type prefix and no body, for example `added audit store`, `updated migration runner docs`, `fixed rls policy for settings`. The lefthook `commit-msg` hook only checks that the first line is 3 to 100 characters.

PR titles (and therefore squash commits) follow Conventional Commits (S01-DR-022). `pnpm pr-refs` (CI job `ci / pr-refs`) enforces this regular expression on the PR title:

```text
^(feat|fix|perf|refactor|test|docs|build|ci|chore|revert)(\([a-z0-9-]+\))?!?: .{5,100}$
```

- Types: `feat`, `fix`, `perf`, `refactor`, `test`, `docs`, `build`, `ci`, `chore`, `revert`.
- Scope (optional, lowercase letters, digits and hyphens): a spec (`s05`) or a package (`kernel`).
- `!` before the colon marks a breaking change.
- Subject: 5 to 100 characters after `: `.

Examples: `feat(kernel): add outbox publisher`, `docs(adr): ratify ADR-004`, `fix(s15)!: rename remote key`.

### `Refs:` lines

The PR body links the change to tasks and requirements. `pnpm pr-refs` reads every body line that starts with `Refs:` (after trimming), splits the rest on commas and whitespace, and classifies each token:

| Token kind     | Pattern                                                                                                                             | Examples                                                          |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Task ID        | `T\d{2}-\d{3}`                                                                                                                      | `T02-014`                                                         |
| Requirement ID | `S\d{2}-DR-\d{3}`, `S\d{2}-AC-\d{3}`, `[A-Z]{2,5}-\d{3}`, `NFR-[A-Z]+-\d{3}`, `INV-\d{2}`, `ACC-\d{3}`, `D-\d{2}`, `IF-\d{2}[a-z]?` | `S02-DR-085`, `AUD-001`, `NFR-SEC-002`, `INV-01`, `D-14`, `IF-02` |

Rules:

- `feat`, `fix` and `perf` PRs fail unless the `Refs:` lines contain at least one task ID and at least one requirement ID. Example: `Refs: T02-014, S02-DR-085, AUD-001`.
- Other types do not require `Refs:`, but add one whenever the change belongs to a task.
- Spike IDs (`SPK-01`) and decision-log IDs (`DL-005`) may appear but count as neither a task nor a requirement.

### The DONE gate (from 16 December 2026)

From 16 Dec 2026 00:00 PT (08:00 UTC), `pnpm pr-refs` also fails when both of these hold:

- the PR body contains a ticked checkbox line with the word DONE (the template's `- [ ] DONE` line, once ticked; the match is case-insensitive), and
- a task ID in `Refs:` has a section in its spec's `tasks.md` that still holds an `OPEN` flag in `docs/ADR/spikes/verify-register.yaml`.

Resolve the flag through the owning spike (or remove the DONE tick) before merging. Because the check matches any ticked line containing the word DONE, do not add other checkbox lines with that word to the PR body.

## Pull requests

1. Open the PR from your task branch. The [PR template](.github/pull_request_template.md) asks for a summary, the `Refs:` line, the claims touched, the evidence label, verification notes and the Definition of Done checklist.
2. Keep each PR to one task where possible. Contract, kernel, migration, manifest and `.github` changes need two reviews.
3. Regenerate generated files in the same PR: `pnpm verify-flags` when you add, change or remove a `[VERIFY: SPK-nn]` flag; the ADR index and decision log when an ADR changes.

### Required checks

S01-DR-025 defines these required checks for `ci.yml` (on every PR and every push to `main`). `ci / verify-flags` reports counts only and does not block.

| CI check              | Local equivalent today                                                |
| --------------------- | --------------------------------------------------------------------- |
| `ci / install`        | `pnpm install --frozen-lockfile`                                      |
| `ci / format`         | `pnpm format:check`                                                   |
| `ci / lint`           | `pnpm lint && pnpm lint:root`                                         |
| `ci / typecheck`      | `pnpm typecheck`                                                      |
| `ci / deps`           | `pnpm deps:check`                                                     |
| `ci / unit`           | `pnpm test`                                                           |
| `ci / integration`    | `pnpm test:integration`                                               |
| `ci / migrations`     | `pnpm db:check` (role bootstrap twice runs in CI; runner is IF-04)    |
| `ci / build`          | `pnpm build`, then `pnpm no-eval` (bundle scan, S06-DR-034)           |
| `ci / forge-lint`     | `pnpm forge:guards env` and `pnpm forge:lint` (may need login)        |
| `ci / contract-check` | `pnpm contract-check` (placeholder until IF-46)                       |
| `ci / api-report`     | `pnpm turbo run api-report`; accept a change with `api-report:update` |
| `ci / secrets`        | gitleaks over the PR's commits (see [Secrets](#secrets))              |
| `ci / docs`           | `pnpm docs:check && pnpm adr:lint && pnpm glossary:lint`              |
| `ci / pr-refs`        | `pnpm pr-refs` (needs a PR event; check your title and body by hand)  |

## Definition of Done

A task is `DONE` only when its acceptance criteria pass in CI (and live, for integration tasks) and its documentation is updated. The PR template carries the SRS §24 Definition of Done (items 1 to 20) as a checklist; reviewers do not accept a DONE tick while the checklist is incomplete (S01-DR-024). Items that do not apply to a change are left unticked and explained in the PR.

## Honesty labels

Every test result, report, demo artifact and PR states which labels apply (S01-DR-024):

| Label             | Use it when                                                                                   |
| ----------------- | --------------------------------------------------------------------------------------------- |
| `LIVE`            | The result comes from a real Atlassian site and a deployed control plane with no fake adapter |
| `OFFLINE_FIXTURE` | The result comes from fakes or fixtures (for example unit tests, Testcontainers runs)         |
| `SYNTHETIC`       | The data is generated (for example seeded demo namespaces)                                    |

- Never describe an `OFFLINE_FIXTURE` or `SYNTHETIC` result as `LIVE`. A `LIVE` result that captured an `OFFLINE_FIXTURE` fact fails as `HONESTY_VIOLATION`.
- Release gates G and H, and any MCP claim, require `LIVE` evidence.
- Record a missing observation as a gap; do not invent results.

## ADRs and spikes

The process is described in [docs/ADR/README.md](docs/ADR/README.md). In short:

- New ADR: `pnpm gen:adr "<title>"`, fill every section, add the row to the index in `docs/ADR/README.md`, then run `pnpm adr:lint` and `pnpm docs:check`. Title the PR `docs(adr): …`.
- The decision log ([docs/ADR/decision-log.md](docs/ADR/decision-log.md)) is append-only. Never edit or delete a row. A status change is a new row with the same ID at the bottom of the table; the last row for an ID is its current status. `pnpm adr:lint` checks the table header, the ID formats (`D-nn`, `DL-nnn`, `PRG-DEC-nn`) and rejects a repeated row that does not change the status.
- `pnpm adr:lint` also blocks an `Accepted` or `Amended` ADR that cites a spike still `PLANNED`, or a spike with `CONTRADICTED` outcomes unless the ADR has an Addenda section.
- New spike: `pnpm gen:spike <nn> <slug>` writes `docs/ADR/spikes/SPK-<nn>-<slug>.md`. Record every question's outcome (`CONFIRMED`, `CONTRADICTED`, `PARTIAL`, `UNRESOLVED`) with evidence; never record an outcome without evidence. Redacted evidence goes under `docs/ADR/spikes/evidence/SPK-<nn>/`; `raw/` subfolders are gitignored.

## Verify flags

A statement about platform behaviour that a spike has not confirmed carries a flag in the exact form `[VERIFY: SPK-nn]` with the real spike number, optionally followed by a question reference, for example `[VERIFY: SPK-01 Q04]` or `[VERIFY: SPK-01, SPK-05]`.

- `pnpm verify-flags` scans the specs (`docs/specs/` or `plans/specs/` next to the repository), `docs/**/*.md` and `.ts`, `.tsx`, `.yml` and `.yaml` files under `apps/` and `packages/`, and merges the flags into `docs/ADR/spikes/verify-register.yaml`. It keeps recorded statuses; a flag whose text changes becomes a new `OPEN` entry and the old one is archived.
- In the register, edit only `status` (`OPEN`, `CONFIRMED`, `CONTRADICTED`, `PARTIAL`), `evidence`, `resolvedAt` and `resolvedBy`, and set them from spike outcomes.
- `pnpm verify-flags --check` exits non-zero when the register is stale (new or removed flags). Commit the regenerated register in the same PR as the flag change.
- Open flags on a task block its DONE tick from 16 December (see [The DONE gate](#the-done-gate-from-16-december-2026)).

## Generators

Generators refuse to overwrite existing files.

| Command                      | Arguments                                                     | Result                                                                                   |
| ---------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `pnpm gen:adr "<title>"`     | Free-text title                                               | `docs/ADR/ADR-<nnn>-<slug>.md` with the next number, `status: Proposed` and today's date |
| `pnpm gen:spike <nn> <slug>` | Two-digit spike number and a slug                             | `docs/ADR/spikes/SPK-<nn>-<slug>.md` with `start` set to today                           |
| `pnpm gen:module <name>`     | One of the S00 §6 module names                                | `apps/control-plane/src/modules/<name>/index.ts`                                         |
| `pnpm gen:migration <m> <d>` | Module (`kernel` or a module name with `_`) and a description | `apps/control-plane/migrations/NNNN_<module>_<desc>.sql` with the next contiguous number |

Module names: `tenancy`, `iam`, `source`, `context`, `compiler`, `extraction`, `designer`, `procedure`, `testing`, `runtime`, `work`, `evidence`, `audit`, `deviation`, `change`, `integration`, `agent-gateway`, `analytics`, `validation`, `ops`. `pnpm db:check` rejects gaps, duplicates and badly named migration files.

## Code rules

- Dependency rules R-DEP-01 to R-DEP-11 (`pnpm deps:check`) and the ESLint layers are summarized in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#packages-and-dependency-rules). Zero violations are allowed and there is no baseline file.
- Dependencies are pinned to exact versions (`save-exact`). Node engine mismatches fail `pnpm install` (`engine-strict`).
- Use role-based or synthetic identities in code, fixtures and docs; never commit real names, email addresses or account IDs.

## Secrets

- Never commit `.env` or any `.env.*` file except `.env.example`; `.gitignore` enforces this. Put local values in `.env.local`.
- `.env.example` holds only non-secret local defaults. Its database and S3 credentials are fixed values for the local Docker stack and are never used elsewhere.
- Real secrets live in the cloud secret manager, GitHub Environments or the team password manager, never in the repository, Forge environment variables, Custom UI bundles, logs or spike evidence. Forge environment variable names are restricted by `apps/forge/forge-env.schema.json`; names matching `SECRET`, `TOKEN`, `KEY` or `PASSWORD` are rejected (S01-DR-036).
- Secret scanning (S01-DR-032): a lefthook pre-commit hook runs a gitleaks staged scan with Prettier and ESLint. The hook is advisory; the CI job `ci / secrets` (gitleaks over the PR diff, plus full history nightly) is authoritative. The rules live in `.gitleaks.toml` (default ruleset plus PostgreSQL URLs with passwords, pasted JWTs such as FITs, and `TELEMETRY_PSEUDONYM_SALT` or `CURSOR_HMAC_KEYS` values outside `.env.example`); the hook skips the scan if the `gitleaks` binary is not installed. `lefthook.yml` also checks commit subjects against Conventional Commits.
- If a secret is committed or pushed, rotate it first, then remove it, and tell the PM.
