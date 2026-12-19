# Codegeist 2026 official-requirements checklist (draft)

Spec: S23 T23-001 (design §3.3). The rows paraphrase the requirements as the S23 specification recorded them. No official page has been re-read for this draft, so no rule text is quoted, and every row carries `[VERIFY: official rules]` until a person reads the pages below and fills in the date. Do not treat any row as confirmed.

Official pages to read (S23-DR-002): the [rules](https://codegeist2026.devpost.com/rules), the [event page](https://codegeist2026.devpost.com/) and the [resources page](https://codegeist2026.devpost.com/resources).

## Verification notes

| Date | Who                        | Pages read | Rule changes found | Checklist changes |
| ---- | -------------------------- | ---------- | ------------------ | ----------------- |
|      | `[VERIFY: official rules]` |            |                    |                   |

A change opens a decision-log entry. A new required form field becomes a new OR row with an owner the same day.

## Deadline

| Item                | Value                                                                          |
| ------------------- | ------------------------------------------------------------------------------ |
| Submission deadline | 22 Dec 2026 12:00 PT = 20:00 UTC = 23 Dec 01:30 IST `[VERIFY: official rules]` |

## Checklist

Status values: `OPEN`, `MET`, `N/A`. Everything is `OPEN` in this draft.

| ID    | Requirement (paraphrase)                                                                       | Status | Evidence or what is needed                                                                                                                                                                                                                                                                                                  | Owner            |
| ----- | ---------------------------------------------------------------------------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| OR-01 | The submission is a genuine Forge app `[VERIFY: official rules]`                               | OPEN   | Manifest with Jira global page and issue panel and a remote: [apps/forge/manifest.yml](../../../apps/forge/manifest.yml). Live install of the production environment is not yet evidenced.                                                                                                                                  | PM, S15          |
| OR-02 | It integrates with at least one Atlassian product `[VERIFY: official rules]`                   | OPEN   | Jira issue panel and global page; Confluence page import. Tests: `apps/control-plane/test/integration/demo-story.test.ts`, `apps/control-plane/test/integration/source-import.test.ts`. Live evidence: demo beats 1, 2 and 4.                                                                                               | PM               |
| OR-03 | An installation link is provided and works `[VERIFY: official rules]`                          | OPEN   | Not yet available. Needs the production Forge environment deployed and a link checked from a separate account on a fresh site `[VERIFY: SPK-01]` (S23-DR-007).                                                                                                                                                              | PM (deploy), S23 |
| OR-04 | The app runs consistently for judging `[VERIFY: official rules]`                               | OPEN   | Needs the hosted control plane (`<JUDGE_HOST>`, not chosen) and a health probe; backup per the judge-environment plan. No evidence yet.                                                                                                                                                                                     | PM (host), S22   |
| OR-05 | Setup instructions are provided `[VERIFY: official rules]`                                     | OPEN   | Draft [INSTALL-JUDGES.md](../../INSTALL-JUDGES.md); fixtures in [DEMO-FIXTURES.md](../../DEMO-FIXTURES.md). Needs a non-developer dry run (Gate I).                                                                                                                                                                         | S23              |
| OR-06 | A public YouTube video is provided `[VERIFY: official rules]`                                  | OPEN   | Script drafted: [DEMO-SCRIPT.md](../../DEMO-SCRIPT.md). Recording and upload still to do; check public visibility and the oEmbed response.                                                                                                                                                                                  | PM               |
| OR-07 | Video length is under 5:00 (project gate: strictly under 300 s) `[VERIFY: official rules]`     | OPEN   | Planned 4:35 in DEMO-SCRIPT. Measure the cut with ffprobe.                                                                                                                                                                                                                                                                  | PM               |
| OR-08 | A technology explanation is included `[VERIFY: official rules]`                                | OPEN   | Draft in [DEVPOST.md](submission/DEVPOST.md), sections "How we built it".                                                                                                                                                                                                                                                   | S23              |
| OR-09 | A category is selected `[VERIFY: official rules]`                                              | OPEN   | Planned: Apps for Specialized Industries; fallback Apps for Business Teams by PM decision (OQ1, due 20 Dec).                                                                                                                                                                                                                | PM               |
| OR-10 | Bonus categories are selected only when they work and have evidence `[VERIFY: official rules]` | OPEN   | To decide at submission. The Rovo agent works and has evidence ([SPK-05](../../ADR/spikes/SPK-05-rovo-mcp.md)), so the agent bonus can be claimed. The MCP module is deployed but no client has been connected, so that bonus has no evidence yet. Teamwork Graph is not built. Marketplace needs a listing or review link. | PM               |
| OR-11 | The submission is complete before the deadline `[VERIFY: official rules]`                      | OPEN   | Deadline above. Archive the Devpost confirmation.                                                                                                                                                                                                                                                                           | PM               |
| OR-12 | Any further field the form requires on the verification date `[VERIFY: official rules]`        | OPEN   | Unknown until the form is read. Candidates from the spec: testing instructions, repository link, whether credentials for a reference site may be shared (assumption A1, due 15 Dec).                                                                                                                                        | PM               |

## Requirements this repository cannot confirm

- The exact wording, the judging criteria and the prize and bonus rules: not in the repository. `[VERIFY: official rules]`
- Whether a repository link or a testing site is required or allowed. `[VERIFY: official rules]`
- Forge distribution and install-link mechanics for the production environment. `[VERIFY: SPK-01]`
- Whether judges can use Rovo on their plans: it is needed for section 12 of the judge guide and for nothing else there. `[VERIFY: SPK-05]`, `[VERIFY: SPK-02]`
