---
id: SPK-03
title: Jira and Confluence APIs and events
owner: S15
status: PLANNED # PLANNED | IN_PROGRESS | COMPLETE
timebox: 2d
start: 2026-12-10
due: 2026-12-11
decisions: [D-10]
adrs: [ADR-008, ADR-011, ADR-014]
consumers: [S03, S04, S05, S11, S14, S15]
---

# SPK-03 — Jira and Confluence APIs and events

## Summary

| Outcome      | Count |
| ------------ | ----- |
| OPEN         | 19    |
| CONFIRMED    | 0     |
| CONTRADICTED | 0     |
| PARTIAL      | 0     |
| UNRESOLVED   | 0     |

SPK-03 confirms on a real Forge dev site the Jira and Confluence REST shapes, product event
identifiers and payloads, and delivery behavior that the S15 gateway, event ingress and S04 source
ingestion depend on. **Owners:** S15 leads (Jira, events, scopes; task T15-001); S04 owns the
Confluence section (Q10–Q15; task T04-001). Questions come from S15 requirements §9.3–§9.4, S04
requirements §9.4, S05 requirements OQ-2/OQ-3 and §9.4, S03 requirements Q3 and A2/A3, and platform
constraints PC-5, PC-6 and PC-8.

**No live run has happened yet.** Every question is `OPEN`; nothing in this report is an
observation.

Timebox 2d is the upper bound of estimate M for T15-001 (T04-001 is S); the window is 10–11 Dec (S00
architecture.md §18). Some answers are needed by 12–13 Dec (S15 Q-4, S05 OQ-2).

**Follow-ups:**

- Commit sanitized fixtures for every client method used in R1
  (`packages/atlassian-gateway/src/testing/recorded/`,
  `apps/control-plane/src/modules/source/__fixtures__/confluence/`).
- Record the token-lease dispatch versus Forge-function fallback decision with SPK-01 Q06 (T15-001).
- R2 addenda, outside this timebox: Jira mention/comment API for notifications (S11 OQ-6), JSM
  request properties (S15 Q-8), bulk modified-since search (S04 OQ-4), custom-field reflection
  (T15-042), event re-verification after submission (T04-040).

## Environment

| Item              | Value                                                                              |
| ----------------- | ---------------------------------------------------------------------------------- |
| Run dates         | Planned 2026-12-10 to 2026-12-11 (PT); not started                                 |
| Sites             | DEV-1 (Jira + Confluence); DEV-2 if DEV-1 lacks a product                          |
| Forge environment | `development`                                                                      |
| Forge CLI version | Not yet recorded (`forge --version`)                                               |
| Forge packages    | Not yet recorded (exact `@forge/*` versions in the probe)                          |
| REST API versions | Not yet recorded (Jira and Confluence endpoint versions used per question)         |
| Test data         | Jira project with linked issues; Confluence test space and page per T04-001 step 1 |
| Test users        | U01 (pos-admin), U06 (pos-requester), U12 (pos-restricted)                         |
| Operator          | S15 (workstream D) with S04 for the Confluence section                             |

## Questions

<!-- prettier-ignore -->
| Q | Question | Method | Outcome | Evidence | Decision impact |
| --- | --- | --- | --- | --- | --- |
| Q01 | Does the Jira JQL search endpoint paginate with `nextPageToken`/`isLast` or `total`, and is there a reliable last-page signal? | Paginate a search past one page as the user | OPEN | — | S05 completeness (OQ-3, ADR-011); S15 risk R-15-07 |
| Q02 | Issue read shapes: field metadata for custom fields, and whether `updated`/changelog can serve as the record version | Read issues with custom fields; inspect metadata and changelog | OPEN | — | S05 register adapter (S05-DR-078) |
| Q03 | Can the my-permissions API confirm `BROWSE_PROJECTS` for the register projects? | Call as U06 and U12 | OPEN | — | S05-D3 completeness rule |
| Q04 | Can the absence of issue security be verified by API, as user or as app, or is admin attestation the only option? | Probe issue-security scheme visibility as user and app | PARTIAL: as the user, only a Jira administrator can read schemes (others get 403); the app principal is not probed | [q04](evidence/SPK-03/20261218-q04-issue-security.json) | ADR-011; S00 ruling R-03; S05 OQ-2 |
| Q05 | Does create-issue accept entity `properties`, and can `jira:entityProperty` index `procedureos.intent` for JQL `issue.property[...]` search? | Create with properties; search by alias | OPEN | — | S15-DR-037 idempotency; fallback label `pos-ijb-<jobId>` (S15 Q-2, A-3) |
| Q06 | Does remote-link upsert by `globalId` behave idempotently? | Create the same remote link twice | OPEN | — | S15 backlinks |
| Q07 | Which group-membership and site/product-admin check endpoints work with `read:jira-user` without admin permission; are groups addressed by stable ID; what rate limits apply? | Call as U01 and U06 | PARTIAL | [q07](evidence/SPK-03/20261211-q07-site-admin-check.json) | S03-DR-024, S03-DR-028 bootstrap; S15 Q-4; S03 Q3 |
| Q08 | Do Jira and Confluence on one site share the same account and group directory? | Compare identities and groups across products | OPEN | — | S03 A2; D-14 |
| Q09 | Jira trigger event identifiers and payloads for issue created/updated/deleted; is "issue moved" distinct from "issue updated"? | Probe triggers; move an issue between projects | OPEN | — | S15-DR-007 mapping; S15 Q-3 |
| Q10 | Is the Confluence page body available in ADF, and does storage format work as a fallback? | Fetch the test page in both representations as the user | OPEN | — | S04-D1; S04-DR-020 |
| Q11 | Which version metadata fields exist (number, when, by, `minorEdit`, status values including archived)? | Inspect page and version responses | OPEN | — | S04-DR-008, S04-DR-080 |
| Q12 | Can historical version N−1 body and metadata be retrieved, as user and as app? | Fetch the previous version | OPEN | — | S04-DR-012 (`REFERENCE_ONLY`, R2) |
| Q13 | Can the app read page metadata without the body, and how do page restrictions affect user and app reads? | Read as app; restrict the page; read as U12 | OPEN | — | ADR-008 app context for version detection; S04 drift detection |
| Q14 | Which granular Confluence scopes do the v2 page and version APIs require? | Minimize scopes until calls fail | OPEN | — | PC-8 scope table; S15 Q-5 |
| Q15 | Confluence page event identifiers and payloads for created/updated/trashed/restored/deleted/moved; does the payload include the version number? | Install triggers; edit the page 3 times | OPEN | — | S04-DR-070; S04 edge case E5; ADR-014 |
| Q16 | Trigger delivery delay, duplicates and ordering over at least 10 samples, and retry behavior when the remote returns 5xx | Timestamp edits versus delivery; replay with a failing endpoint | OPEN | — | PC-5 (delay up to 3 min); S15 ingress retries; ADR-014 |
| Q17 | Async event limits: count, payload size, rate, retries, cycles | Documentation + probe, with SPK-01 Q03/Q09 | OPEN | — | PC-6; S02 ingress |
| Q18 | Rate-limit headers and 403/404 error shapes for Jira and Confluence | Trigger throttling and permission errors | OPEN | — | S15 gateway backoff and error mapping |
| Q19 | Least-privilege scope table with a justification per scope | Assemble from Q01–Q15 and SPK-01 Q14 | OPEN | — | PC-8; NFR-SEC-002; S15 scope explanation |

## Findings

### Q01 — JQL pagination and last-page signal

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** A reliable signal lets S05 assert `COMPLETE_WITHIN_DECLARED_SCOPE`; otherwise
  ADR-011 records the alternate termination rule (T05-003 edge case). Completeness is never computed
  from `total`.

### Q02 — Issue shapes and version field

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** Fixes the S05 record normalization and the version used for freshness.

### Q03 — My-permissions for `BROWSE_PROJECTS`

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** Required for the S05-D3 user-context completeness rule.

### Q04 — Issue-security verification

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** No API path means admin attestation is the only route (S00 ruling R-03);
  otherwise coverage is `PARTIAL`.

### Q05 — Entity properties on create and JQL search

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** Contradicted: reconciliation uses the `pos-ijb-<jobId>` label (risk R-15-03).

### Q06 — Remote-link upsert by `globalId`

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** Determines whether backlink writes need a lookup before retry.

### Q07 — Group membership and admin checks

- **Observation:** As a site administrator (U01), `GET /rest/api/3/mypermissions` for `ADMINISTER`
  and `SYSTEM_ADMIN`, called with the forwarded user token under `read:jira-user` and
  `read:jira-work`, identified the caller as an administrator, and `claimTenantAdministration`
  granted `ORG_ADMIN`. Still unobserved: whether `read:jira-user` alone suffices, the answer for a
  non-administrator (U06), group membership endpoints, group IDs and rate limits.
- **Evidence:** [q07](evidence/SPK-03/20261211-q07-site-admin-check.json)
- **Consequence:** Fixes the S03 directory operations (IF-10 scope P-10); a broad scope or tight
  rate limit means direct user grants in the demo (S03 plan risk).

### Q08 — Shared directory across products

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** Confirms S03 assumption A2 for one tenant per site.

### Q09 — Jira event identifiers and payloads

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** Mapping stays isolated in `apps/forge/src/triggers`; differences are absorbed
  there and by reconciliation (risk R-15-04).

### Q10 — ADF versus storage format

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** ADF unavailable: the storage-XHTML normalizer becomes primary (S04 risk RS-1).

### Q11 — Version metadata fields

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** Fixes `SourceVersionDetected` fields and the status vocabulary for S04-DR-008.

### Q12 — Historical version retrieval

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** Decides whether the R2 `REFERENCE_ONLY` mode can display past text.

### Q13 — App metadata reads and page restrictions

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** Confirms the ADR-008 app-context use for version-metadata detection.

### Q14 — Granular Confluence scopes

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** Feeds the S15 scope table and manifest.

### Q15 — Confluence event identifiers and payloads

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** No version in the payload: S04 always schedules a metadata check (edge case E5).

### Q16 — Delivery delay, duplicates and retries

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** Confirms PC-5 and the S14/S04 reconciliation design; retry behavior decides
  whether routing failures return 5xx (S15 design §7.1).

### Q17 — Async event limits

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** Fills the PC-6 limits table with documentation links.

### Q18 — Rate-limit headers and error shapes

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** Fixes gateway backoff and error mapping.

### Q19 — Least-privilege scope table

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** Completes PC-8 with SPK-01 Q14.

## Contradictions raised

None. No observations have been recorded.

## Verify-register updates

None. Every SPK-03 entry in the verify register remains `OPEN`.

## Redaction checklist

- [ ] No Forge Invocation Tokens, user/system tokens, API tokens or `Authorization` headers.
- [ ] Atlassian accountIds replaced by `<accountId:U01>`-style placeholders or salted hashes.
- [ ] No email addresses or real personal names; test users appear by estate key (U01–U14).
- [ ] Cloud IDs, installation IDs and app IDs truncated to the first 8 characters plus `…`.
- [ ] Screenshots blurred for tokens, accountIds, emails, avatars and site URLs.
- [ ] Recorded payloads and fixtures contain only spike-created issues, pages and spaces.
- [ ] Evidence files named `<YYYYMMDD>-<qNN>-<desc>.<ext>` under `evidence/SPK-03/`.

## How to run

Human prerequisites, in order:

1. SPK-01 round trip working on DEV-1 (IF-02) and `forge login` done on the operator machine.
2. DEV-1 with Jira and Confluence; site-admin rights for the operator; users U01, U06 and U12 able
   to sign in, with U12 restricted from the test project and page.
3. Test data: a Jira project with linked issues and a custom field; a Confluence test space and page
   with headings, numbered clauses `QS-1.1…`, lists, a table, a panel, an unsupported macro and an
   include macro (T04-001 step 1).
4. A spike branch with a probe manifest declaring issue and page triggers, one remote endpoint with
   user and system tokens, one scheduled trigger and the candidate scopes (T15-001 step 1)
   [VERIFY: SPK-03], deployed to `development` only.

```sh
nvm use
forge --version
pnpm forge:lint
pnpm forge:deploy:dev
cd apps/forge
# flags [VERIFY: SPK-01]
forge install --upgrade --site <DEV-1 site> --product jira -e development
forge install --upgrade --site <DEV-1 site> --product confluence -e development
forge logs -e development        # trigger deliveries; redact before saving
cd ../..
# after sanitized fixtures are committed
pnpm --filter @procedureos/atlassian-gateway test -- recorded
pnpm --filter @procedureos/control-plane test -- confluence-source.port.contract
pnpm verify-flags --check
```

Reviewers: S01, S04 and S05 owners (T15-001); S15 owner for the Confluence section (T04-001).
