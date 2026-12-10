---
id: SPK-02
title: Teamwork Graph
owner: S05
status: PLANNED # PLANNED | IN_PROGRESS | COMPLETE
timebox: 2d
start: 2026-12-10
due: 2026-12-12
decisions: [D-11, D-12]
adrs: [ADR-007, ADR-011]
consumers: [S05, S15, S16, S17, S21, S23]
---

# SPK-02 — Teamwork Graph

## Summary

| Outcome      | Count |
| ------------ | ----- |
| OPEN         | 12    |
| CONFIRMED    | 0     |
| CONTRADICTED | 0     |
| PARTIAL      | 0     |
| UNRESOLVED   | 0     |

SPK-02 establishes on the dev site which supported curated or persisted Teamwork Graph queries
return relationships for a Jira issue (qualification request → linked NCR), plus content and team
relations, and determines object scopes, manifest entries, call paths, identifier formats, caps and
omission behavior (task T05-001; S05 requirements OQ-1 and §9.4; platform constraints PC-1 to PC-3).
Its results decide ADR-007 and the D-11/D-12 call path, and seed
`adapters/teamwork-graph/registry-seed.ts` with observed identifiers only.

**No live run has happened yet.** Every question is `OPEN`; nothing in this report is an
observation.

Timebox 2d is the upper bound of estimate M for T05-001; the window is 10–12 Dec (S00
architecture.md §18).

**Follow-ups:**

- If no supported query returns issue relationships, record the fallback plan (content/team
  relations, `FRONTEND_BRIDGE`, labeled direct-source fallback) and triage Gate G on 16 Dec (S05
  risk RC-1, program risk R-03).
- If SPK-02 is inconclusive by 12 Dec, ADR-007 is accepted with the `FRONTEND_BRIDGE` default and
  re-decided on 15 Dec (T05-002).
- Q12 (Graph connectors, PC-3) is an R3 addendum and is not run inside this timebox.

## Environment

| Item              | Value                                                                                                    |
| ----------------- | -------------------------------------------------------------------------------------------------------- |
| Run dates         | Planned 2026-12-10 to 2026-12-12 (PT); not started                                                       |
| Sites             | DEV-1                                                                                                    |
| Forge environment | `development`                                                                                            |
| Forge CLI version | Not yet recorded (`forge --version`)                                                                     |
| Forge packages    | Not yet recorded (exact `@forge/bridge` version used for the frontend call)                              |
| Test data         | Two Jira issues linked by an issue link, plus a Confluence page linked from one of them (T05-001 step 1) |
| Test users        | U01 (pos-admin) for registry verification; U12 (pos-restricted) for permission behavior                  |
| Operator          | S05, workstream D                                                                                        |

## Questions

<!-- prettier-ignore -->
| Q | Question | Method | Outcome | Evidence | Decision impact |
| --- | --- | --- | --- | --- | --- |
| Q01 | Which supported curated or persisted queries return linked work items for a Jira issue (qualification request → linked NCR)? | Call each candidate query from Custom UI as the current user; record request, response, IDs and errors | OPEN | — | ADR-007; D-12; Gate G; registry seed (T05-024) |
| Q02 | Which queries return content and team relations (alternates if Q01 fails)? | Same as Q01 for the Confluence page and team | OPEN | — | Gate G fallback (RC-1) |
| Q03 | Which object scopes and manifest permission entries does each query require? | Compare declared scopes with query results | OPEN | — | S15 manifest (P-05-14); PC-1 |
| Q04 | Does a server-side user-context path exist besides `requestTeamworkGraph`? | Probe a backend call as the user; record the evidence or its absence | OPEN | — | S05-DR-081; flag `context.graph.backendPath`; ADR-007 call path |
| Q05 | Does `requestTeamworkGraph` run as the current user, and is it impossible to call as the app? | Frontend probe as U01 and U12; attempt an app-context call | OPEN | — | D-11; PC-2; S17 |
| Q06 | What identifier formats are returned (ARIs, issue IDs, keys)? | Inspect recorded responses | OPEN | — | Output mapping (S05-DR-080); edge case "ARIs without issue IDs" |
| Q07 | What pagination and result caps apply? | Query with more results than one page | OPEN | — | Registry `max results` (S05-DR-080) |
| Q08 | With one object scope removed, does the query return an error or silently omit data? | Remove a scope, redeploy, rerun | OPEN | — | S05-DR-085; PC-1 omission test |
| Q09 | What are latency p50/p95 over 20 calls, and what do rate-limit responses look like? | Timed loop of 20 calls; record throttling responses | OPEN | — | S05 performance budget; S21 daily canary (S21-DR-035) |
| Q10 | How long after a new Jira link is created does it appear in Graph results? | Create a link, poll the query, record the lag | OPEN | — | S21 `waitFor` default (S21 OQ-04); S23 judge instructions (A3) |
| Q11 | Is Teamwork Graph available on judge-compatible sites? | Documentation + check on a second site | OPEN | — | S23 prerequisites (S23 A3); Gate G |
| Q12 | Graph connector object types, relationships and SDK limits (R3 addendum) | Connector reference review | OPEN | — | PC-3; S15 ADR-007 connector addendum |

## Findings

### Q01 — Query for linked Jira work items

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** Confirmed: the registry seed gets the observed query identifier and Gate G has a
  live path. Contradicted: Gate G is at risk (R-03); evaluate Q02 alternates and the labeled
  fallback.

### Q02 — Content and team relations

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** Provides alternate discovery inputs if Q01 fails (RC-1).

### Q03 — Object scopes and manifest entries

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** S15 declares the scopes in the manifest (P-05-14); discovery stays `UNAVAILABLE`
  until they are declared.

### Q04 — Server-side user-context path

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** Present: `BACKEND_AS_USER` becomes available behind `context.graph.backendPath`.
  Absent: `FRONTEND_BRIDGE` with signed tickets is the only path (S05-DR-082).

### Q05 — Principal of `requestTeamworkGraph`

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** Confirms PC-2 and the D-11 rule that the app principal is never used for Graph.

### Q06 — Returned identifier formats

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** Defines the output mapping; ARIs without issue IDs are resolved through a Jira
  read (T05-001 edge case).

### Q07 — Pagination and caps

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** Sets registry `max results` and truncation reporting.

### Q08 — Missing-scope behavior

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** An error lets S05 populate `missingScopes`; silent omission confirms why
  discovery never asserts coverage (S05-DR-083, S05-DR-085).

### Q09 — Latency and rate limits

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** Sets S05 timeouts and the S21 canary thresholds.

### Q10 — Indexing lag after seeding

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** Sets the S21 Graph wait (design default 120 s) and the S23 "Check status"
  guidance.

### Q11 — Availability on judge-compatible sites

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** Unavailable: S23 drops Graph claims and uses the labeled direct-source path.

### Q12 — Graph connectors (R3 addendum)

- **Observation:** Not yet observed; outside the R1 timebox.
- **Evidence:** —
- **Consequence:** Input to the S15 ADR-007 connector addendum (T15-061). S15 requirements also
  propose a separate connector spike; see the decision log before running it.

## Contradictions raised

None. No observations have been recorded.

## Verify-register updates

None. Every SPK-02 entry in the verify register remains `OPEN`.

## Redaction checklist

- [ ] No Forge Invocation Tokens, user/system tokens, API tokens or `Authorization` headers.
- [ ] Atlassian accountIds replaced by `<accountId:U01>`-style placeholders or salted hashes.
- [ ] No email addresses or real personal names; test users appear by estate key (U01–U14).
- [ ] Cloud IDs, installation IDs and ARIs truncated to the first 8 characters of each opaque ID
      plus `…`.
- [ ] Screenshots blurred for tokens, accountIds, emails, avatars and site URLs.
- [ ] Recorded Graph responses (`__tests__/fixtures/graph/*.json`) contain only spike-created issues
      and pages.
- [ ] Evidence files named `<YYYYMMDD>-<qNN>-<desc>.<ext>` under `evidence/SPK-02/`.

## How to run

Human prerequisites, in order:

1. SPK-01 round trip working on DEV-1 (IF-02): app deployed and installed in the `development`
   environment, `forge login` done on the operator machine.
2. Teamwork Graph available on DEV-1 [VERIFY: SPK-02]; site-admin rights for the operator.
3. Test data from T05-001 step 1 created on DEV-1, and users U01 and U12 able to sign in.
4. A spike branch whose manifest declares the candidate Graph object scopes and permissions
   [VERIFY: SPK-02], deployed to `development` only.

```sh
nvm use
forge --version
pnpm --filter @procedureos/web build
pnpm forge:lint
pnpm forge:deploy:dev
# re-install if the scope set changed (flags [VERIFY: SPK-01])
cd apps/forge && forge install --upgrade --site <DEV-1 site> --product jira -e development && cd ../..
# after recordings are committed (sanitized)
pnpm --filter @procedureos/control-plane test -- teamwork-graph.port.contract
pnpm verify-flags --check
```

The frontend calls (Q01–Q10) run from the probe Custom UI in the Jira global page as U01 and U12.
Q08 repeats the deploy with one scope removed. Reviewers: S15 owner and program lead (T05-001).
