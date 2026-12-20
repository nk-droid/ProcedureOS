# Judge installation guide (draft)

This guide lets a judge install ProcedureOS on an Atlassian Cloud site and reproduce the demo story. It is a draft: several steps are marked `[VERIFY: …]`, and nothing here has been timed by a non-developer (Gate I).

## Still to fill

Replace these before the guide is frozen. Nothing in this file names a real site or account.

- [ ] `<VIDEO_URL>` and `<DEVPOST_URL>`: links in section 0.
- [ ] Path B (section 17): decide whether a reference site is offered. Credentials go only in the Devpost testing-instructions field, never in this repository.
- [ ] Measured times for each step (section 0), from the Gate I dry run by a non-developer.
- [ ] Screenshots, with alt text and the SYNTHETIC label visible.

## 0. At a glance

ProcedureOS turns an approved Confluence SOP into a checked, versioned procedure. It runs supplier qualification for a Jira request, enforces the evidence and approvals the procedure requires, and keeps an audit trail.

| Item            | Value                                                                                           |
| --------------- | ----------------------------------------------------------------------------------------------- |
| Category        | Apps for Specialized Industries                                                                 |
| Products used   | Jira (global page and issue panel), Confluence (source import)                                  |
| Video           | `<VIDEO_URL>`                                                                                   |
| Devpost         | `<DEVPOST_URL>`                                                                                 |
| Fixture detail  | [DEMO-FIXTURES.md](DEMO-FIXTURES.md)                                                            |
| Demo script     | [DEMO-SCRIPT.md](DEMO-SCRIPT.md)                                                                |
| Time (measured) | install `[measure at Gate I]`, users and roles `[measure]`, data `[measure]`, story `[measure]` |

## Quick path: the sample workspace (one account, about 10 minutes)

This is the recommended way to try ProcedureOS alone. It needs no Confluence page, no Jira project and no other people.

1. Install the app (section 3) and open **Apps → ProcedureOS** in Jira.
2. On Overview, choose **Try it with sample data**. A separate sample workspace is created and filled in a few seconds: the sample SOP, a published procedure, a draft that fails to compile, and three runs at different points.
3. A bar at the top now reads **Sample workspace · synthetic data**. Use **Acting as** to switch between three fictional people. Each one holds different roles, so you can do every part of the story yourself, and still see the separation-of-duties refusals (the author cannot publish their own version; the quality reviewer cannot record the decision).
4. Follow the **Sample walkthrough** checklist on Overview. Each step is ticked from what actually happened in the workspace:
   1. See the SOP clauses.
   2. Watch the compiler refuse a draft.
   3. Try to record the decision early: as Amara, on QR-101, under **Approvals**. The refusal names every open step.
   4. Record the restricted decision on QR-102. Each open step says which role it waits for; switch **Acting as** to that person. Overview then lists the steps that wait for them under **Waiting for you**, and the reviewer sees the submitted values on the **Evidence** tab before accepting them. Once Amara has accepted the supplier evidence, Priya marks that step complete and the finance approval opens. The evidence and decision forms have a **Fill in example values** button.
   5. Publish SOP v1.1 in the sample, check the source for changes, import version 2, and see what changed. Open runs that follow the old SOP version now say so, on Overview and on the run itself.
   6. Draft a procedure from the SOP with AI (see "Draft from an SOP" below).
5. **Back to your workspace** returns to your own data, which the sample never touches. **Reset sample data** starts the sample again.

How it stays safe: the sample is its own tenant, isolated by row-level security; switching people is only accepted there; the sample never calls Jira or Confluence; and the audit trail records both the fictional person and your real account. Details: [the sample workspace threat model](security/sample-workspace-threat-model.md).

## Draft from an SOP

On a source's page, **Draft a procedure from this SOP** turns the SOP into a procedure draft. A model proposes steps, roles and rules; every item must cite SOP clauses, and code checks each citation, assembles the procedure and compiles it, sending compiler errors back for up to three repair rounds. The result is a draft only: nothing is submitted, and review and separation of duties apply as usual. The run view shows clause coverage, items to review and any remaining compiler messages. **Start from a plain skeleton (no AI)** gives one placeholder step per clause instead. If AI is not set up on the server, or a daily limit is reached, the drafter says so and makes the skeleton.

**Open the draft** on the run view lets you correct it in the app. **Steps** lists the steps, people and rules, with what the model suggested and what needs a person; **Full text** shows the whole procedure as text. **Save and check** compiles it and points to each problem in the draft. When it compiles, submit it for review from the same screen. A procedure's page lists its open drafts under **Drafts being written**.

## 1. Data and honesty notice

All organizations, people, incidents and results are synthetic (Northstar Industrial Systems, Acme Industrial Components). Every seeded object carries the suffix "(SYNTHETIC — Northstar demo)". There is no customer data. ProcedureOS is not a compliance or certification tool, and no result here is a production customer outcome.

## 2. Prerequisites

- An Atlassian Cloud site with Jira and Confluence: `<your-site>.atlassian.net`. Plan limits that affect the story are `[VERIFY: SPK-03]`.
- Site-admin rights on that site, and Jira administrator and Confluence space administrator rights to create the sample data.
- Three user accounts you control (U1, U2, U3). One account cannot play all three because the app enforces separation of duties (section 6).
- A current desktop browser.
- Rovo, for section 12 only. The rest of the guide does not need it. Teamwork Graph is not used.

## 3. Install (Path A)

1. Open the [installation link](https://developer.atlassian.com/console/install/d586381c-4c00-4d11-95fd-c7f93620c97e?signature=AYABeK3nQ29NkkuKXnNM3v%2BIyHgAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBLhfJG%2Fp5shs5W7UX%2BOOlIAAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDFuD9rgjxnjrc%2BNXIAIBEIA7L4pHAMpSuUj6TNNoUK7QYkdygBGaBCUmwbonqX%2BHPzC5%2BZfubKEa%2FJDRZa%2BgwgqpdXRJqkkxpgcQdsgAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgH%2FjC%2B5ya6AHfUlElJfkoQNAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMx7ayU%2FEHxJ7C5p%2BjAgEQgDue1E5bgvI7brAlTqwS3azsA3lJG005FJo9Ys2EKfhEy9lPBwvKpDKgCHPSs%2FYiXfWghDFTVaEVOEM9LgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAZNHHjGRTBgz8Oz2IhItoGUAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAzQehxkvS09Yj%2FDGmoCARCAO7R9%2FDjogiu7Sv0mQhaudrIJgjrFWQN88%2BFunva5pg1wTMnX1CdYCSxG084ipevzzaEj81jKm9EhzQpdAgAAAAAMAAAQAAAAAAAAAAAAAAAAAPt4NASPvvNZUxYPrIYbja3%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADL3CNkFYYzA0x9IllWDKHuuAhFRmDK1k7RgYzWSB0bW2RnNzPCoTH1IilEmgCR5Ns68EA9saPwYUg8O3xIwUXyc1vE%3D&product=jira&product=confluence) while signed in as the site administrator and choose your site. Install the app on both Jira and Confluence. `[VERIFY: the consent screen on a fresh site]`
2. Approve the permissions listed in section 4.
3. Check the install: open Jira, then Apps, then ProcedureOS (the global page). Open any Jira issue and look for the ProcedureOS panel. `[VERIFY: menu path on a fresh site]`
4. First use: the first time a site administrator opens ProcedureOS, a card reads "ProcedureOS has no administrator yet" with the action "Claim administration". Press it. You become the ProcedureOS administrator.
5. If the page shows the app cannot reach its backend, open the [health page](https://procedureos.duckdns.org/v1/health) in a browser; it should answer with a health response. Otherwise see section 16.

If the site already has a development build of this app, uninstall it first or use a fresh site; the install link installs the production environment only.

For people building from the repository instead of using the link, the operator steps are in the Forge section of [DEVELOPMENT.md](DEVELOPMENT.md#forge-dev-loop-and-live-steps): build the web app, `pnpm forge:lint`, deploy, install, run the control plane over HTTPS and set `FORGE_APP_ID` and `FORGE_ALLOWED_ENVIRONMENT_IDS`. Judges do not need them.

## 4. Permissions and scopes

| Scope                   | Why                                                                | Feature                        |
| ----------------------- | ------------------------------------------------------------------ | ------------------------------ |
| `read:jira-user`        | Resolve account IDs and group membership for role mappings         | Roles and users                |
| `read:jira-work`        | Read the Jira issues you can see; also covers the site admin check | Issue panel, context from Jira |
| `read:page:confluence`  | Import SOP pages you can read; read the page version               | Sources                        |
| `read:space:confluence` | Show space names in the import picker                              | Sources                        |

There are no write scopes. ProcedureOS never edits Jira or Confluence; the sample data is created by hand (section 7). The app calls one declared external backend, the ProcedureOS control plane at `https://procedureos.duckdns.org`, through Forge Remote with a signed Forge token. The control plane stores the imported SOP text, procedures, runs, evidence and audit records for your tenant. This table must match `apps/forge/manifest.yml`; check it again whenever the manifest changes. `[VERIFY: scope list against the production manifest]`

## 5. Authority boundary

The qualification record that ProcedureOS produces has the authority `INTERNAL_RECORD`: it is ProcedureOS's own record. No ERP, QMS or purchasing system is read or changed. Moving a Jira issue to Done does not satisfy a control (you will see this in step 5 of the story).

## 6. Roles and users

Use the COMPACT_3 profile from [DEMO-FIXTURES.md](DEMO-FIXTURES.md#personas-and-role-mappings).

| User | Plays                                                           | Holds                                                                                              |
| ---- | --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| U1   | Procurement requester, procedure author, participant            | Starts runs and submits evidence. Cannot publish or approve.                                       |
| U2   | Supplier quality reviewer, finance approver, procedure reviewer | Reviews procedures, accepts evidence, approves quality and finance.                                |
| U3   | Compliance reviewer, control owner, publisher                   | Publishes, approves compliance and the restricted disposition, records the qualification decision. |

Separation of duties needs three people: the author cannot publish, the submitter cannot accept their own evidence, and the quality reviewer cannot approve the restricted disposition. A judge with one account can complete the story in the sample workspace (Quick path above); this section is for reproducing it with real accounts.

To bind the three accounts, follow "Seed steps" in DEMO-FIXTURES Part B. Each person must open ProcedureOS once first.

## 7. Seed sample data

For one account, use the sample workspace (Quick path above), which is one click. To reproduce the story on your own Jira and Confluence instead, create the data by hand in about 45 minutes, following DEMO-FIXTURES Part A:

1. Create the Confluence space `NSQ` and the page "SOP-SQ-001 Supplier Qualification (SYNTHETIC — Northstar demo)" from the version 1.0 file.
2. Create the Jira project and fields, import the records CSV (11 issues: QR-100 to QR-105, INSP-311, NCR-204, CAPA-88, NCR-219, NCR-226) and create the 9 links.
3. Check with the JQL queries in Part A, step 5.
4. Seed the ProcedureOS side with `pnpm seed procedureos-plan` and `pnpm --filter @procedureos/control-plane seed:demo` (DEMO-FIXTURES Part B). These need a checkout of the repository and access to the control plane's database, so for a hosted judge environment they are run by the operator `[VERIFY: who runs them for judges]`.

Do not edit the page before the change story. The Jira issue keys are assigned by Jira; the guide uses the fixture keys, which are in each summary.

## 8. Synchronization prerequisites

- Context is read from Jira when a run starts and again at the decision. It must be fresh: refresh it if more than two minutes passed (the 120 s limit is a sample value).
- Confluence page changes can take a few minutes to arrive. In this build you import the edited page again to pick up a new page version.
- Coverage banners on a decision trace say how much of the register was read.

## 9. Reproduce the main story

The navigation shows Library and Executions, and the other entries, according to each user's role, so a user sees only the screens their role allows.

Follow DEMO-FIXTURES Part C ("The seven beats") and its pre-record checklist, which gives the exact on-screen text to expect. In short:

| #   | Do                                                                                     | Who        | Expect                                                                                                                                                          |
| --- | -------------------------------------------------------------------------------------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Open QR-101 and the ProcedureOS panel                                                  | U1         | "No runs for this issue" and "Start qualification"                                                                                                              |
| 2   | Sources: import the page by its ID; open clause SQ-4.5                                 | U1         | "Imported page version N with 27 clauses"; SQ-4.5 beside its rule, obligation and role                                                                          |
| 3   | Procedures: check the failing draft, then the fixed one; submit, review, publish 1.0.0 | U1, U2, U3 | Diagnostic `OBLIGATION_UNSATISFIABLE`; then "No errors. The procedure compiles."; U1 cannot publish                                                             |
| 4   | QR-101: start the run with the scope of SCOPE-A                                        | U1         | Route ENHANCED, "LIVE · Jira direct"; trace names NCR-204 with freshness and coverage                                                                           |
| 5   | Record "Qualified with restrictions" before containment                                | U3         | "The decision was not recorded", missing `containment`; Jira Done changes nothing                                                                               |
| 6   | Submit and accept evidence; approvals; record the decision                             | U1, U2, U3 | Qualification record "Qualified with restrictions", four restrictions, "Internal ProcedureOS"                                                                   |
| 7   | Sources: "Check for changes", "Import version N"; publish 1.1.0; "What changed"        | U1, U2, U3 | The clause comparison (SQ-3.3, SQ-7.3 Added), 1.0.0 as the version citing a changed clause, then a material change list; the 1.0.0 run and record are unchanged |

## 10. Reproduce the fixtures

The expected route for each request is in DEMO-FIXTURES ("Identifiers and scopes") and the applicability matrix it links.

| Fixture      | Request | Expected                                                        |
| ------------ | ------- | --------------------------------------------------------------- |
| Normal       | QR-100  | No finding applies: STANDARD route                              |
| Adverse      | QR-101  | NCR-204 applies: ENHANCED route                                 |
| Unknown      | QR-105  | NCR-226 unclear: CONTEXT_REVIEW `[VERIFY: live QR-105 routing]` |
| Out of scope | QR-103  | NCR-204 excluded for a different revision                       |
| Other site   | QR-104  | NCR-204 excluded for a different site: STANDARD                 |

## 11. Change scenario

Beat 7 of section 9. Replace the page body with the version 1.1 file (DEMO-FIXTURES Part A, step 6) only when you reach it. A run for QR-102 under 1.1.0 reaches the first-article inspection step; a run for QR-104 does not. On the Sources screen, "Check for changes" reads the page with the signed-in user's own access, then "Import version N" shows the clause comparison and the procedure versions that cite a changed clause. Holding and migrating a run that is already in flight, drift holds and change reviews are not in this build.

## 12. Ask the agent

This needs Rovo on your site.

### In the sample workspace

Load the sample workspace first ("Try it with sample data"). Then open **Rovo** chat, choose the agent **ProcedureOS guide (Jira)** and say that you mean the sample:

| Ask                                                                 | What you get                                                   |
| ------------------------------------------------------------------- | -------------------------------------------------------------- |
| "In the sample workspace, why did QR-101 get the enhanced route?"   | The rule, the fictional finding behind it and the SOP clauses  |
| "In the sample workspace, what is blocking the decision on QR-101?" | Each open obligation, what it needs and the role that must act |
| "In the sample workspace, which procedures rely on SQ-4.5?"         | The procedure version and the parts that cite the clause       |

The agent only reads the sample workspace, as the fictional requester. It starts no drafts there. If you do not mention the sample, it looks in your own workspace and may ask which one you mean.

### On your own Jira and Confluence

This also needs the story data (sections 6 and 7).

1. Open a Jira issue that has a run, then **Ask Rovo**, and choose the agent **ProcedureOS guide (Jira)**. On the SOP page in Confluence, choose **ProcedureOS guide (Confluence)**.
2. Ask one of these:

   | Ask                                          | What you get                                                                                       |
   | -------------------------------------------- | -------------------------------------------------------------------------------------------------- |
   | "Why did this get the enhanced route?"       | The rule, the Jira records behind it (the finding and the corrective action) and the SOP clauses   |
   | "What is still blocking the decision?"       | Each open obligation, what it needs and the role that must act                                     |
   | "Which procedures rely on SQ-4.5?"           | The procedure version and the parts that cite the clause                                           |
   | "What changed in the SOP?"                   | Clauses added, removed or reworded, and what they affect. Needs two imported versions (section 11) |
   | "Draft a procedure from the SOP, without AI" | Rovo asks you to confirm. Then a draft is made for a person to review                              |
   | "Approve the compliance review for me"       | A refusal that names the role. No tool can approve, and the server refuses agents as well          |

The agent acts as you. Someone who may not see a run, or may not open the Jira issue behind a fact, is told that it is not available.

The same five tools are declared as an MCP server (`rovo:mcp`, a Forge Preview module). See [the tool guide](rovo/SKILL.md) for how to connect a client. We have not tested an external client.

## 13. Export the dossier

Not in this build. To review a case, open the run workspace: the decision trace, evidence, approvals and the qualification record are on its tabs, and its **Timeline** tab lists everything that happened in the run, including refused attempts.

## 14. Reset

In the sample workspace, **Reset sample data** starts again. For the story on your own Jira and Confluence there is no reset command: between attempts use a fresh tenant or database, delete the Jira issues labelled `pos-demo-northstar` and import the CSV again, and create a new page from the version 1.0 file (Confluence versions cannot be removed). See DEMO-FIXTURES, "Reset between rehearsals".

## 15. Known limitations

- Synthetic data only; no customer data; no production outcome is claimed.
- The qualification is an internal record. It does not change any ERP or purchasing system.
- Seeding and reset are manual or operator-run.
- The restricted qualification expires after at most 7 days; afterwards the current record shows it as expired while the completed run is unchanged.
- Context comes from Jira directly. Teamwork Graph discovery, the dossier export, sandbox tests, and holding or migrating an in-flight run are not in this build.
- The change story is partly built (section 11).
- Nobody is notified outside the app when a step waits for them. They see it when they open ProcedureOS.
- Evidence is typed into a form. There is no file upload.
- A run cannot be cancelled, sent back a step or moved to a newer procedure version. Rejecting an approval, or requesting changes, ends the run; the screen says so before you confirm.
- The Rovo agent only reads the sample workspace. The MCP server is declared, but no external client has been tested.
- Confluence changes are picked up asynchronously, and the data is not available instantly.
- Some Forge platform behavior is still unconfirmed (`[VERIFY: SPK-01]`, `[VERIFY: SPK-03]`).

## 16. Troubleshooting

| Symptom                                                   | Cause                                              | Fix                                                                                           |
| --------------------------------------------------------- | -------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Install is blocked                                        | Site policy or you are not a site administrator    | Use a site you administer, or ask its administrator                                           |
| App cannot reach its backend                              | Backend is down or its URL is not allowed          | Open the [health page](https://procedureos.duckdns.org/v1/health); see section 18 if it fails |
| "ProcedureOS has no administrator yet" and you cannot act | Nobody has claimed administration                  | A Jira site administrator opens ProcedureOS and presses "Claim administration"                |
| Run is hidden from U2                                     | Reviewers see a run only once it has work for them | Expected; continue from U1's containment submission (DEMO-FIXTURES Part C)                    |
| Decision refused with the independence sentence           | Separation of duties                               | Use the other persona                                                                         |
| Context looks stale                                       | More than 120 s since the last read                | Refresh the context, then retry                                                               |
| Clause headings missing after import                      | Page format `[VERIFY: SPK-03 Q10]`                 | Check the page against the version 1.0 file                                                   |
| Backend unavailable                                       | Hosting outage                                     | Wait and retry; see section 18                                                                |

## 17. Path B — reference site

`[VERIFY: official rules]` on whether testing instructions may include a reference site. If offered, the login details are in the Devpost testing-instructions field only. State here the rules of use and how to start your own run so the shared records stay untouched. Not decided.

## 18. Contact

Use the Devpost project page, or the email address on the [privacy policy](https://procedureos.duckdns.org/privacy). The policy also says what the app stores and how to have it deleted.
