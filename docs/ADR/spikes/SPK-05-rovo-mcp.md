---
id: SPK-05
title: Rovo agent, actions and MCP
owner: S16
status: IN_PROGRESS # PLANNED | IN_PROGRESS | COMPLETE
timebox: 2d
start: 2026-12-10
due: 2026-12-13
decisions: [D-13]
adrs: [ADR-009]
consumers: [S01, S15, S16, S17, S21, S23]
---

# SPK-05 — Rovo agent, actions and MCP

## Summary

| Outcome      | Count |
| ------------ | ----- |
| OPEN         | 6     |
| CONFIRMED    | 4     |
| CONTRADICTED | 0     |
| PARTIAL      | 4     |
| UNRESOLVED   | 0     |

SPK-05 confirms on a real site how the ProcedureOS Operations Agent and its tools must be declared
and how Rovo and `rovo:mcp` invoke them, before the S16 generator (`gen:rovo`) and the agent gateway
harden around assumptions. It is the evidence for ADR-009 (D-13) and for platform constraint PC-4
(`rovo:mcp` Preview, `app.rovo` metadata, enforcement on 5 Jan 2027, skill-name length; see
[platform-constraints.md](platform-constraints.md)). Questions come from task T16-001, S16
requirements §9.3 (Q-1 to Q-5) and §9.4, and the SPK-05 verify flags in S16, S21 and S23.

One live session on 19 Dec 2026 answered eight questions in full or in part. The rest are `OPEN`.

Schedule (S16 implementation plan §3.1): probe agent with one GET action deployed and `forge lint`
recorded on 10 Dec; Q-1 to Q-3 (here Q01–Q08) answered by 12 Dec; Q-4 and Q-5 (here Q10, Q12, Q13)
and the report filed on 13 Dec. Review on 13 Dec by S16, S01 and PM. The FIT-claim question (Q06) is
run together with SPK-01 Q02, whose report carries the "Rovo/MCP FIT claims" section.

**Follow-ups:**

- Set `ROVO_NAME_MAX` and the action-verb mapping in the generator from Q02 and Q05; update the
  SPK-05 verify flags in S16 design §2.2 (T16-001 step 5).
- Record the decisions T16-001 requires: actions vs `rovo:skill`, single router vs per-action
  functions, and the MCP go/no-go inputs for the 19 Dec 18:00 PT meeting (S16, PM, S23), which is
  logged as a `PRG-DEC` entry.
- If the FIT for a Rovo invocation lacks the end user's accountId, raise R-16-01 the same day; there
  is no fallback to app context (T16-001 edge case).
- If `rovo:mcp` is absent on the judge-site edition, mark MCP as R2 immediately (T16-001 edge case,
  R-16-04).

## Environment

| Item              | Value                                                                                                                                     |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Run dates         | Planned 2026-12-10 to 2026-12-13 (PT); not started                                                                                        |
| Sites             | DEV-1 (Rovo enabled [VERIFY: SPK-05]); one judge-compatible site or plan check for Q12 and Q14                                            |
| Forge environment | `development`                                                                                                                             |
| Forge CLI version | Not yet recorded (`forge --version`)                                                                                                      |
| Probe             | Manifest under `apps/forge/spikes/spk-05/`: agent, one GET action, one CREATE action, one function that calls the remote (T16-001 step 1) |
| Test users        | Two estate users with Rovo access and distinct accountIds (proposed U11 pos-ops and U12 pos-restricted)                                   |
| MCP client        | Not yet chosen (Q13)                                                                                                                      |
| Operator          | S16, workstream F                                                                                                                         |

## Questions

<!-- prettier-ignore -->
| Q | Question | Method | Outcome | Evidence | Decision impact |
| --- | --- | --- | --- | --- | --- |
| Q01 | What is the `rovo:agent` module schema: required keys, prompt as an inline string or resource, conversation starters, how actions are referenced? | Deploy the probe agent; `forge lint`; open it in Rovo chat | CONFIRMED | [q00](evidence/SPK-05/20261219-q00-rovo-live-session.json) | S16-DR-001; S16 design §2.2 |
| Q02 | Are tools declared as `action` modules or as `rovo:skill` modules for R1, and which `actionVerb` values exist and how do they behave? | Probe one GET and one CREATE action; read the manifest reference | PARTIAL: `action` with GET and TRIGGER work; CREATE is not probed | [q00](evidence/SPK-05/20261219-q00-rovo-live-session.json) | T16-001 decision; S16 requirements Q-3; generator verb mapping (READ → GET, DRAFT → CREATE) |
| Q03 | Which `app.rovo` metadata fields are required, and what does `forge lint` report with and without them? | `forge lint` and deploy with and without the `app.rovo` block | PARTIAL: lint is clean with `app.rovo` (tag, description, keywords); not tried without it | [q00](evidence/SPK-05/20261219-q00-rovo-live-session.json) | S16-DR-004; S16-AC-002; ROV-006; PC-4 |
| Q04 | Is `app.rovo` enforcement still dated 5 Jan 2027, and what happens to an app that lacks the metadata after that date? | Developer changelog and documentation, with the checked date | OPEN | — | PC-4; S00 architecture §19.11 ruling (S16/S23); S21 GA check; S23 edge case |
| Q05 | What is the maximum action/skill name length, and which characters are accepted (generator rule `^[a-z][a-z0-9_]*$`)? | Deploy names at and beyond candidate limits | OPEN | — | `ROVO_NAME_MAX` (S16-DR-004); S16 design §2.2 rule 3; PC-4 |
| Q06 | When Rovo invokes an action, does the function receive the end user's identity, and does the FIT it sends to the remote carry accountId, module key and invocation type? | Invoke as two users; capture redacted payloads and FIT claims | CONFIRMED | [q00](evidence/SPK-05/20261219-q00-rovo-live-session.json) | S16-DR-020; S16 A-1 and Q-1; R-16-01; with SPK-01 Q02 |
| Q07 | Which input types do actions accept (scalars, enums, arrays, nested objects), and what are the input size limits? | Probe inputs of each type | OPEN | — | S16 A-2 (flattened scalars); Q-2; R-16-02 |
| Q08 | How are outputs of 8, 24 and 64 KiB handled, and how do markdown and links render in Rovo chat? | Return fixed-size outputs; screenshot the chat | OPEN | — | S16-DR-025 (24 KiB cap); Q-2; R-16-03 |
| Q09 | Does Rovo ask the user to confirm before running a non-GET action verb? | Invoke the CREATE action; record any prompt | CONFIRMED for TRIGGER | [q00](evidence/SPK-05/20261219-q00-rovo-live-session.json) | S16 A-4; S16-DR-091; S16-DR-100 (R2 NOTIFY) |
| Q10 | Does Rovo pass Jira issue context (issue key or ID) into an action invoked from an issue? | Invoke from Rovo chat opened on a Jira issue; inspect the payload | CONFIRMED | [q00](evidence/SPK-05/20261219-q00-rovo-live-session.json) | S16 requirements Q-4 ("this execution") |
| Q11 | Does the action payload include an invocation ID and the action key, and is the ID stable across Rovo retries? | Inspect payloads; force a timeout to provoke a retry | OPEN | — | S16 E-10 idempotency key; `platform_invocation_ref` (S16 design §3.2) |
| Q12 | Is `rovo:mcp` available (Preview) on DEV-1 and on judge-compatible sites, and what is its module schema for exposing tools? | Site and plan check; deploy a `rovo:mcp` probe if available | PARTIAL: deployed on DEV-1 and its address answers; judge sites not checked | [q00](evidence/SPK-05/20261219-q00-rovo-live-session.json) | S16 A-3 and Q-5; R-16-04; MCP go/no-go (19 Dec); PC-4 |
| Q13 | Which compatible MCP client can connect through the Atlassian MCP setup and list and call the app's tools? | Connect one candidate client; call a READ tool | OPEN | — | S16-DR-093 (MCP-006); S21 OQ-03 |
| Q14 | Is Rovo enabled on DEV-1 and STG, and is it available on the plans judges are likely to use? | Site administration and plan documentation | PARTIAL: enabled on DEV-1; plans not checked | [q00](evidence/SPK-05/20261219-q00-rovo-live-session.json) | S01 OQ-03 and E-09; S23-DR-024; S23 assumption A2; with SPK-01 Q12 |

## Findings

### Q01 — `rovo:agent` schema

- **Observation:** Deployed with a file-resource prompt, conversation starters and the action keys. It answers in Jira and Confluence.
- **Evidence:** [q00](evidence/SPK-05/20261219-q00-rovo-live-session.json)
- **Consequence:** Fixes the generated agent block in `apps/forge/manifest/rovo.yml` (S16 design
  §2.2), including whether `prompt` uses a resource reference.

### Q02 — Actions vs `rovo:skill`, and action verbs

- **Observation:** The five tools are `action` modules on remote endpoints. GET runs at once. TRIGGER asks first (Q09).
- **Evidence:** [q00](evidence/SPK-05/20261219-q00-rovo-live-session.json)
- **Consequence:** Decides the module family the generator emits and the verb for each tool class.

### Q03 — `app.rovo` metadata and `forge lint`

- **Observation:** `forge lint` is clean with the block. Deploying without it was not tried.
- **Evidence:** [q00](evidence/SPK-05/20261219-q00-rovo-live-session.json)
- **Consequence:** Sets the fields the build requires (S16-DR-004) and the CI check in S16-AC-002.

### Q04 — Enforcement date

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** If the date has moved, S23 and S21 re-check compliance on the new date.

### Q05 — Name length and characters

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** Sets `ROVO_NAME_MAX`; tool names that exceed it are renamed before the 17 Dec
  catalog freeze.

### Q06 — End-user identity and FIT claims for Rovo invocations

- **Observation:** The FIT carries the person's account ID and names the action key itself (`core:action`), not the endpoint. User and app tokens are forwarded.
- **Evidence:** [q00](evidence/SPK-05/20261219-q00-rovo-live-session.json)
- **Consequence:** Without an end-user accountId, R-16-01 is raised and Gate H is reported failed
  honestly if unresolved; the gateway never falls back to the app principal.

### Q07 — Input types and limits

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** Confirms or removes the flattening table emitted by the generator (A-2).

### Q08 — Output sizes and rendering

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** Confirms the 24 KiB output cap, priority truncation and deep-link format.

### Q09 — Confirmation for non-GET verbs

- **Observation:** A TRIGGER action shows a "Please review" card with its inputs. The remote is called only after "Confirm selected".
- **Evidence:** [q00](evidence/SPK-05/20261219-q00-rovo-live-session.json)
- **Consequence:** Needed only for R2 `NOTIFY` tools; without platform confirmation, `NOTIFY` stays
  unexposed (S16-DR-091).

### Q10 — Issue context

- **Observation:** Yes. On a Jira issue the body has the issue key and ID; on a Confluence page it has the content ID and space.
- **Evidence:** [q00](evidence/SPK-05/20261219-q00-rovo-live-session.json)
- **Consequence:** Without issue context, the agent asks for an execution reference or resolves a
  business key (S16 requirements Q-7).

### Q11 — Invocation ID and action key

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** Without a stable ID, the idempotency key falls back to the input-hash form with a
  60-second window (S16 E-10).

### Q12 — `rovo:mcp` availability and schema

- **Observation:** The module deployed with the action keys under `tools`. Its address answers 401 with sign-in metadata for this app.
- **Evidence:** [q00](evidence/SPK-05/20261219-q00-rovo-live-session.json)
- **Consequence:** Input to the 19 Dec 18:00 PT MCP go/no-go; unavailable means MCP moves to R2 and
  no MCP claim is made.

### Q13 — Compatible MCP client

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** Names the client used for the MCP-006 LIVE journey (S21 MCP-J1, S21 OQ-03).

### Q14 — Rovo enablement and judge plans

- **Observation:** Rovo chat and the agent work on DEV-1 for three accounts.
- **Evidence:** [q00](evidence/SPK-05/20261219-q00-rovo-live-session.json)
- **Consequence:** Sets the judge prerequisites stated in S23-DR-024; if Rovo is not enabled on
  DEV-1, the S01 E-09 path applies (request enablement; S16 uses a second site if needed).

## Contradictions raised

None. No observations have been recorded.

## Verify-register updates

None. Every SPK-05 entry in the verify register remains `OPEN`.

## Redaction checklist

- [ ] No Forge Invocation Tokens, user/system tokens, API tokens, MCP client credentials or
      `Authorization` headers.
- [ ] Atlassian accountIds replaced by `<accountId:U11>`-style placeholders or salted hashes.
- [ ] No email addresses or real personal names; test users appear by estate key (U01–U14).
- [ ] Cloud IDs, installation IDs, invocation IDs and ARIs truncated to the first 8 characters plus
      `…`.
- [ ] Rovo chat transcripts and screenshots blurred for tokens, accountIds, emails, avatars and site
      URLs.
- [ ] Function payload dumps contain only probe data created for this spike.
- [ ] Evidence files named `<YYYYMMDD>-<qNN>-<desc>.<ext>` under `evidence/SPK-05/`.

## How to run

Human prerequisites, in order:

1. SPK-01 round trip working on DEV-1 (IF-02) and `forge login` done on the operator machine.
2. Rovo enabled on DEV-1 [VERIFY: SPK-05]; if it is not, request enablement through the site
   administrator and record the request (S01 E-09). Site-admin rights for the operator.
3. Two estate users with Rovo access able to sign in on DEV-1.
4. The probe manifest under `apps/forge/spikes/spk-05/` (T16-001 step 1), deployed to `development`
   only; whether it runs as its own registered app or as a spike branch of the main app is recorded
   in Environment.
5. For Q12 and Q13: access to a judge-compatible site or plan information, and one candidate MCP
   client installed on the operator machine.

```sh
nvm use
forge --version
cd apps/forge/spikes/spk-05
forge lint                      # with the app.rovo block; save output as evidence
forge lint                      # again with app.rovo removed; save output as evidence
forge deploy -e development
# install flags [VERIFY: SPK-01]
forge install --site <DEV-1 site> --product jira -e development
forge logs -e development       # capture redacted payloads while invoking from Rovo chat
cd ../../../..
pnpm verify-flags --check
```

Invoke each probe action from Rovo chat as both users, first from the global Rovo chat and then from
an issue (Q10). Change output sizes and names between deploys for Q05 and Q08. Q06 captures the FIT
the probe function sends to the control plane with the temporary SPK-01 probe handler, which redacts
claim values at source (SPK-01 "How to run").
