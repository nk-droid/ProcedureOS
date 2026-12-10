---
id: SPK-06
title: AI provider structured extraction
owner: S07
status: PLANNED # PLANNED | IN_PROGRESS | COMPLETE
timebox: 2d
start: 2026-12-11
due: 2026-12-13
decisions: [D-15]
adrs: [ADR-003]
consumers: [S07, S08, S22]
---

# SPK-06 — AI provider structured extraction

## Summary

| Outcome      | Count |
| ------------ | ----- |
| OPEN         | 9     |
| CONFIRMED    | 0     |
| CONTRADICTED | 0     |
| PARTIAL      | 0     |
| UNRESOLVED   | 0     |

SPK-06 measures the D-15 default adapter (Anthropic Messages API, structured outputs) against the
six R1 extraction pass schemas (`OUTLINE`, `ROLES`, `CONDITIONS`, `EVIDENCE`, `EXCEPTIONS`,
`SOURCE_MAPPING`) and the `COMBINED` fallback, and reviews the Forge-hosted LLM option and
`inference_geo`. It is the evidence for the AI-provider addendum to ADR-003 (owner S07, ratify by
2026-12-13 18:00 PT). Questions come from task T07-001, S07 requirements OQ-06, OQ-07 and the S07
SPK-06 verify list (requirements §9.4).

**No run has happened yet.** Every question is `OPEN`; nothing in this report is a measurement. All
numbers this report will contain are labelled `ENGINEERING_BENCHMARK`: they are engineering
measurements on one synthetic SOP, not product, accuracy or performance claims (S07 requirements
§9.2, C-03).

**Live calls are billed.** No live request is sent until two things exist: an API key provisioned by
S22 for the measured workspace, and explicit approval for the planned request count, recorded in the
spike PR. Without the key the spike is blocked (risk R07-1, due 11 Dec 12:00 per the S07
implementation plan).

**Follow-ups:**

- Record the decision T07-001 requires: six passes or `COMBINED` for R1, based on Q01, Q03 and Q04.
- Confirm or revise the S07 latency NFR (requirements §8) and the per-pass budgets (design §9) from
  Q02.
- Record the Forge-hosted LLM outcome (R2 secondary option or rejected) for T07-039 and S07-DR-066.

## Environment

| Item               | Value                                                                                                     |
| ------------------ | --------------------------------------------------------------------------------------------------------- |
| Run dates          | Planned 2026-12-11 to 2026-12-13 (PT); not started                                                        |
| Provider and model | Anthropic Messages API, model `claude-opus-5-5`, adaptive thinking (D-15, S07-DR-017)                     |
| SDK                | `@anthropic-ai/sdk` 1.19.0 (pinned in `tools/spikes/spk-06-ai-provider/package.json`)                     |
| Effort             | `high` (10 runs) and `xhigh` (3 runs) per pass (T07-001 step 1)                                           |
| Workspace and key  | Staging workspace key from S22 (one workspace per environment; caches are per workspace, S07 design §5.6) |
| Corpus             | Northstar SOP v1.0 (IF-11 snapshot) or the S07 fixture; synthetic, no tenant data                         |
| Probe              | `tools/spikes/spk-06-ai-provider/` (written; offline `plan` verified; no live request sent)               |
| Approval           | Not yet given (required before any live call)                                                             |
| Label              | `ENGINEERING_BENCHMARK`                                                                                   |
| Operator           | S07, workstream B                                                                                         |

## Questions

<!-- prettier-ignore -->
| Q | Question | Method | Outcome | Evidence | Decision impact |
| --- | --- | --- | --- | --- | --- |
| Q01 | Are the six R1 pass schemas and the `COMBINED` union schema accepted by `output_config.format`, and what size and complexity limits apply? | Send each schema; record acceptance, errors and first-use latency | OPEN | — | S07 requirements §9.4; S07 design §4.3 schema limits; split or simplify on rejection |
| Q02 | What are p50 and p95 end-to-end latencies for Northstar SOP v1.0 (10 runs at `high`, 3 at `xhigh`), against p50 ≤ 120 s and p95 ≤ 300 s? | Probe runs; per-pass and per-run durations | OPEN | — | S07 latency NFR (requirements §8); design §9 budgets; R07-2; S07-AC-028 |
| Q03 | Do passes 2 and later report `cache_read_input_tokens > 0`? | Record `usage` per pass | OPEN | — | S07-DR-021; S07-AC-026 |
| Q04 | Do different per-pass `output_config.format` schemas break prompt-cache prefix reuse, compared with one `COMBINED` schema? | Same corpus run per-pass and `COMBINED`; compare cache reads | OPEN | — | OQ-07; R07-4; DD-03 |
| Q05 | What are input, cached-input and output token counts per pass and per run? | Record `usage` per call | OPEN | — | S07 design §9 token model; S22 usage dashboards |
| Q06 | How do refusals surface (`stop_reason`, `stop_details.category`), and do server-side refusal fallbacks behave as S07-DR-018 expects, including the served model? | Review documentation; record any refusal seen in the runs | OPEN | — | S07-DR-018; S07-DR-019; DD-04 |
| Q07 | Which stop reasons occur with streaming at `max_tokens` 64,000, and is truncation (`max_tokens`) detectable without parsing partial output? | Record stop reasons; one deliberately low `max_tokens` call | OPEN | — | S07-DR-019 (`TRUNCATED`); chunking rules |
| Q08 | Is a Forge-hosted LLM available to this app, and what is its data boundary? | Documentation and availability review | OPEN | — | OQ-06; T07-039; S07-DR-066 (R2 secondary) |
| Q09 | Is `inference_geo` available for tenant data residency, and with what values and constraints? | Documentation review | OPEN | — | OQ-06; S07-DR-023 |

## Findings

### Q01 — Schema acceptance and size

- **Observation:** Not yet measured.
- **Evidence:** —
- **Consequence:** A rejected schema is split or simplified (T07-001 edge case). S07 design expects
  a one-time compilation latency per new schema [VERIFY: SPK-06]; if measured, staging warm-up after
  deploy is kept.

### Q02 — Latency on Northstar SOP v1.0

- **Observation:** Not yet measured.
- **Evidence:** —
- **Consequence:** p95 above 300 s triggers the R07-2 mitigations: `COMBINED`, per-pass effort
  tuning or more parallel passes.

### Q03 — Cache reads on later passes

- **Observation:** Not yet measured.
- **Evidence:** —
- **Consequence:** Confirms the S07-DR-021 prefix order (system prompt, corpus, pass instruction).

### Q04 — Per-pass schemas and cache reuse

- **Observation:** Not yet measured.
- **Evidence:** —
- **Consequence:** If per-pass schemas defeat caching, R1 uses `COMBINED` or accepts the cost
  (R07-4).

### Q05 — Token usage

- **Observation:** Not yet measured.
- **Evidence:** —
- **Consequence:** Replaces the estimate in S07 design §9; shown to admins as token counts only.

### Q06 — Refusals and server-side fallbacks

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** Confirms or corrects the `REFUSAL` mapping and the served-model field.

### Q07 — Stop reasons and truncation with streaming

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** Confirms the `TRUNCATED` path: output is never parsed and the pass is re-run on
  smaller chunks.

### Q08 — Forge-hosted LLM

- **Observation:** Not yet reviewed.
- **Evidence:** —
- **Consequence:** Positive: T07-039 adds it as an R2 secondary adapter. Negative: the option is
  recorded as rejected in the ADR-003 addendum.

### Q09 — `inference_geo`

- **Observation:** Not yet reviewed.
- **Evidence:** —
- **Consequence:** Decides whether tenant data-residency settings can be offered for AI mode.

## Contradictions raised

None. No observations have been recorded.

## Verify-register updates

None. Every SPK-06 entry in the verify register remains `OPEN`.

## Redaction checklist

- [ ] No API keys, `Authorization` or `x-api-key` headers, or secret-manager ARNs in evidence or
      logs.
- [ ] Only the synthetic Northstar SOP v1.0 or the S07 fixture is sent; no tenant or customer data.
- [ ] Recorded outputs and prompts are limited to that corpus; no other document text.
- [ ] Request IDs and workspace or organization IDs truncated to the first 8 characters plus `…`.
- [ ] Every table and chart is labelled `ENGINEERING_BENCHMARK` with model, effort, date and corpus
      version.
- [ ] Evidence files named `<YYYYMMDD>-<qNN>-<desc>.<ext>` under `evidence/SPK-06/`.

## How to run

Human prerequisites, in order:

1. **Approval for billed calls.** The operator posts the planned request count in the spike PR and
   gets explicit approval before any live call. T07-001 step 1 alone is at least 78 pass calls (6
   passes × 13 runs, single chunk), plus the `COMBINED` comparison (Q04), one low-`max_tokens` call
   (Q07) and schema warm-up requests. Use S07 design §9 for the token estimate.
2. **API key.** S22 provisions the staging workspace key into the secret store (S07 design §12,
   P-13). Load it into the shell as `ANTHROPIC_API_KEY` for the run only; never commit, print or
   paste it. Use this workspace key rather than a personal sign-in such as `ant auth login`, because
   the spike measures the cache behavior of the staging workspace and a personal sign-in may bill
   and cache elsewhere.
3. **Corpus.** Northstar SOP v1.0 as an IF-11 snapshot, or the S07 fixture template if IF-11 or
   IF-43 is not ready.
4. **Probe.** `tools/spikes/spk-06-ai-provider/` (`@procedureos/spike-spk06`). It currently uses a
   SYNTHETIC SOP (`src/corpus.ts`); swap in the Northstar snapshot when IF-11 lands. Live modes refuse
   to run unless `--approved-requests` equals the planned count for that command.

```sh
# Offline: prints the plan (104 requests if every step runs) and the wire-schema sizes for Q01.
pnpm --filter @procedureos/spike-spk06 probe plan
# Live, after approval; each command writes evidence/SPK-06/<date>-<mode>-<effort>-<runs>runs.json
pnpm --filter @procedureos/spike-spk06 probe schemas --effort low --approved-requests 7         # Q01
pnpm --filter @procedureos/spike-spk06 probe runs --runs 10 --effort high --approved-requests 60  # Q02, Q03, Q05-Q07
pnpm --filter @procedureos/spike-spk06 probe runs --runs 3 --effort xhigh --approved-requests 18  # Q02, Q03, Q05
pnpm --filter @procedureos/spike-spk06 probe combined --runs 3 --effort high --approved-requests 18 # Q04
pnpm --filter @procedureos/spike-spk06 probe truncation --effort low --approved-requests 1      # Q07
```

Q01 to Q07 come from probe runs. Q08 and Q09 are documentation reviews; record each source URL with
its checked date. After writing outcomes:

```sh
pnpm verify-flags --check
```
