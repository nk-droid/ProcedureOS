---
id: SPK-00
title: Spike title
owner: S00
status: PLANNED # PLANNED | IN_PROGRESS | COMPLETE
timebox: 1d
start: 2026-12-10
due: 2026-12-11
decisions: []
adrs: []
consumers: []
---

# SPK-00 — Spike title

<!--
How to use this template (remove this comment block in the generated report):

- Create a report with `pnpm gen:spike <nn> <slug>`; it writes `docs/ADR/spikes/SPK-<nn>-<slug>.md`.
- Front matter keys are fixed (schema `tools/dev/schemas/spike.schema.json`):
  - `id`: `SPK-<nn>`, must match the file name.
  - `owner`: owning spec (`S<nn>`); co-owners are named in the Summary.
  - `status`: `PLANNED` (not started), `IN_PROGRESS` (first observation recorded), `COMPLETE`
    (every question has an outcome other than `OPEN`, evidence is linked and the report is
    reviewed).
  - `timebox`: effort cap, e.g. `1.5d`. `start` / `due`: ISO dates.
  - `decisions`: `D-nn` the spike informs. `adrs`: ADRs that cite it. `consumers`: specs that
    wait on it.
- Outcome values in the Questions table:
  - `OPEN` — not yet observed (initial value for every question).
  - `CONFIRMED` — observation matches the spec assumption.
  - `CONTRADICTED` — observation contradicts the assumption; raise it under "Contradictions raised"
    the same day.
  - `PARTIAL` — part confirmed; the residual question becomes a new flag.
  - `UNRESOLVED` — investigated within the timebox, no conclusive answer; flags stay `OPEN`.
- Never record an outcome without evidence. Never invent results.
-->

## Summary

| Outcome      | Count |
| ------------ | ----- |
| OPEN         | 0     |
| CONFIRMED    | 0     |
| CONTRADICTED | 0     |
| PARTIAL      | 0     |
| UNRESOLVED   | 0     |

One paragraph: what was verified, the decisions it changes, and the recommendation.

**Follow-ups:**

- Follow-up item with owner and date.

## Environment

| Item                   | Value                                                                                             |
| ---------------------- | ------------------------------------------------------------------------------------------------- |
| Run dates              | YYYY-MM-DD to YYYY-MM-DD (times in PT)                                                            |
| Sites                  | Site keys from `docs/dev/test-estate.yaml` (for example DEV-1); never full URLs with tenant names |
| Forge environment      | development / staging / production                                                                |
| Forge CLI version      | Output of `forge --version`                                                                       |
| SDK / library versions | Package name and exact version for each probe dependency                                          |
| Runtime                | Node version and Forge runtime identifier                                                         |
| Operator               | Spec and role (not a personal name)                                                               |

## Questions

<!-- prettier-ignore -->
| Q | Question | Method | Outcome | Evidence | Decision impact |
| --- | --- | --- | --- | --- | --- |
| Q01 | Question text | How it is observed | OPEN | — | D-nn, ADR, spec sections affected |

## Findings

### Q01 — Short question title

- **Observation:** Not yet observed.
- **Evidence:** — (link files under `evidence/SPK-00/`)
- **Consequence:** What changes in which ADR, `D-nn` or spec section if confirmed or contradicted.

## Contradictions raised

None. For each contradiction: date, question, decision-log row (`PRG-DEC-nn` or `DL-nnn`), affected
specs and tasks set to `BLOCKED(SPK-00)`.

## Verify-register updates

None yet. For each resolved flag: register entry ID (`vf_…`), new status, evidence anchor. Update
statuses in `verify-register.yaml` through `pnpm verify-flags`, never by hand.

## Redaction checklist

- [ ] No Forge Invocation Tokens, user/system tokens, API tokens or `Authorization` headers.
- [ ] Atlassian accountIds replaced by `<accountId:U01>`-style placeholders or salted hashes.
- [ ] No email addresses or real personal names; test users appear by estate key (U01–U14).
- [ ] Cloud IDs, installation IDs and app IDs truncated to the first 8 characters plus `…`.
- [ ] Screenshots blurred for tokens, accountIds, emails, avatars and site URLs.
- [ ] Recorded payloads scrubbed of page and issue content not created for the spike.
- [ ] Evidence files named `<YYYYMMDD>-<qNN>-<desc>.<ext>` under `evidence/SPK-00/`.

## How to run

Prerequisites (human steps first), then exact commands.

```sh
# commands, in order
```
