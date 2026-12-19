# Demo script — Northstar supplier qualification (draft)

This is the storyboard, shot list and narration for the Codegeist 2026 video. It follows the seven-beat demo story of the R1 cut (PRG-DEC-02) and uses only screens and text that exist today, as written in [DEMO-FIXTURES.md](DEMO-FIXTURES.md) (Part C and its "Pre-record checklist"). Setup and reset steps are in that page; this page does not repeat them.

**Status:** draft for rehearsal. Beat 7 matches DEMO-FIXTURES (Sources: "Check for changes", the clause comparison and the affected procedure versions). The claims audit (T23-026) has run on the Devpost text; read the narration against `docs/release/r1/claims-audit.csv` if you change it.

**Recorded cut (19 December 2026, 4:50):** the video opens with an animated explainer of the problem and a map of the journey in six steps: read the SOP, build the steps, approve and publish, start from Jira, prove and decide, catch changes. The same six steps stay on screen through the demo. It follows the beats below in that order, so the Jira request comes after publication, and it adds four scenes that were built later: the AI drafter's result in the sample workspace and a person finishing that draft in the app's editor (step 2), the ProcedureOS agent in Rovo explaining a route and declining to approve a review (step 5), and opening the sample workspace (before the end card). The music is original. The shot times and narration below are the original plan, not a transcript.

## Limits and rules

- Hard limit: strictly under 5:00 (300 s). Planned total: **4:35 (275 s)**; acceptable range 255–290 s.
- Every synthetic object on screen carries its "(SYNTHETIC — Northstar demo)" suffix or a visible SYNTHETIC label. The first title card says the data is fictional.
- Every compressed wait or hand-off between users shows a lower-third "Time skipped: …".
- Integration labels show only what is true: this build resolves context from Jira directly, so the label reads "LIVE · Jira direct". Do not show a Teamwork Graph label; it is not in this story. Show Rovo only where the ProcedureOS agent really answers.
- A restricted qualification is never styled green, and the narration says "restricted" each time.
- No claim of compliance, certification, customers, savings or comparison. The qualification record is an internal ProcedureOS record; say so on screen in beat 6.
- Record on the prepared site with fresh runs (see DEMO-FIXTURES, "Reset between rehearsals" and "Checks before recording"). Notifications off; browser bookmarks hidden; persona display names only.

## Cast

U1, U2 and U3 are the COMPACT_3 personas from DEMO-FIXTURES Part B.

| User | Plays                                                           | Does on camera                                                                       |
| ---- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| U1   | Procurement requester, procedure author                         | Beats 1–4, submits evidence in beat 6                                                |
| U2   | Supplier quality reviewer, finance approver, procedure reviewer | Reviews the procedure (beat 3), accepts evidence and approves (beat 6)               |
| U3   | Compliance reviewer, qualification control owner, publisher     | Publishes (beat 3), tries the early decision (beat 5), records the decision (beat 6) |

## Timed table

| Beat | Start | End  | Seconds | Title                                    | DEMO-FIXTURES beat | SEQ / DEM                        |
| ---- | ----- | ---- | ------- | ---------------------------------------- | ------------------ | -------------------------------- |
| 1    | 0:00  | 0:30 | 30      | The request and what is at stake         | 1                  | SEQ-01, DEM-001, DEM-010         |
| 2    | 0:30  | 1:00 | 30      | The SOP clause beside its rule           | 2                  | SEQ-02                           |
| 3    | 1:00  | 1:50 | 50      | Compile, fix, publish                    | 3                  | SEQ-03, SEQ-04                   |
| 4    | 1:50  | 2:40 | 50      | Start from the issue; the decision trace | 4                  | SEQ-05, SEQ-06, DEM-002, DEM-003 |
| 5    | 2:40  | 3:10 | 30      | Qualifying too early is rejected         | 5                  | SEQ-07, DEM-004                  |
| 6    | 3:10  | 4:00 | 50      | Evidence, approvals, restricted record   | 6                  | SEQ-08, DEM-011                  |
| 7    | 4:00  | 4:25 | 25      | The SOP changes; version 1.1             | 7                  | SEQ-10, SEQ-11, SEQ-14 (thin)    |
| End  | 4:25  | 4:35 | 10      | End card                                 | —                  | DEM-009, DEM-010                 |
|      |       |      | **275** | Total (4:35)                             |                    |                                  |

SEQ-09 and SEQ-12/13/15/16 (active-run change handling, agent, dossier) are not in the R1 demo cut. The recorded cut shows only the agent answering and declining; it shows and claims no other part of them.

## Beat 1 — The request and what is at stake (0:00–0:30)

Persona: U1. Source: DEMO-FIXTURES beat 1.

| Time      | Shot | Screen                                                                                                     | Overlay                                                                        | Narration                                                                                                                                                      |
| --------- | ---- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0:00–0:08 | 1.1  | Title card over Jira issue QR-101                                                                          | "SYNTHETIC DATA — Northstar Industrial Systems and Acme (fictional)"           | "This is a fictional manufacturer. Everything you will see is synthetic data."                                                                                 |
| 0:08–0:22 | 1.2  | Jira QR-101 with the ProcedureOS issue panel before a run: "No runs for this issue", "Start qualification" | Scope shown on a lower-third: Acme Site A, bracket BRK-17 revision C, Plant 01 | "Procurement wants Acme's Site A qualified to supply bracket BRK-17, revision C, to Plant 01. A supplier-quality reviewer has to decide whether that is safe." |
| 0:22–0:30 | 1.3  | Jira NCR-204 (open non-conformance on the same supplier site and part)                                     | "SYNTHETIC"                                                                    | "An open non-conformance on that exact part is already on file. If it is missed, the supplier is cleared on incomplete information."                           |

Capture note: the scope chip appears in the panel only after the run of beat 4 exists. Re-record or insert the chip shot after beat 4 (DEMO-FIXTURES beat 1). Show the app version once if the Admin page provides it `[VERIFY: where the version is shown]`.

## Beat 2 — The SOP clause beside its rule (0:30–1:00)

Persona: U1. Source: DEMO-FIXTURES beat 2.

| Time      | Shot | Screen                                                                                                                                | Overlay                                       | Narration                                                                                                                                                       |
| --------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0:30–0:40 | 2.1  | Sources screen, "Import a Confluence page": paste the page ID, press "Import page"; message "Imported page version N with 27 clauses" | "Time skipped: page created beforehand"       | "The procedure starts from the approved Confluence SOP. ProcedureOS imports the page and records the page version."                                             |
| 0:40–1:00 | 2.2  | Open clause SQ-4.5; "Clauses and where they are used" shows Rule `applicableQualityRisk`, Obligation `containment`, and the Role      | Clause ID and page version badge stay visible | "Clause 4.5 sits next to the rule it drives, the evidence it requires and the role that must provide it. Change the clause and the link shows what it touches." |

Order note: the rule, obligation and role rows appear only after the procedure of beat 3 is compiled (DEMO-FIXTURES beat 2). Either record beat 2 after beat 3 and cut it in this order, or show the import in 2.1 and return to SQ-4.5 after beat 3.

## Beat 3 — Compile, fix, publish (1:00–1:50)

Personas: U1 authors, U2 reviews, U3 publishes. Source: DEMO-FIXTURES beat 3 and "Diagnostic before the fix".

| Time      | Shot | Screen                                                                                                                                                                                        | Overlay                                                     | Narration                                                                                                                                              |
| --------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1:00–1:15 | 3.1  | Procedures, "Create a procedure from a draft": paste the CF-UNAUTHORIZED-SUCCESS-PATH draft, "Check draft"; table "Compile diagnostics" shows `OBLIGATION_UNSATISFIABLE` with "Suggested fix" | "Draft with one edit: a path skips the independent review"  | "Here is a draft where one success path skips the independent quality review. The compiler refuses it and says how to fix it."                         |
| 1:15–1:28 | 3.2  | Paste v1.0.0, "Check draft": "No errors. The procedure compiles."; enter version and release notes, "Submit for review"                                                                       | "Time skipped: typing release notes"                        | "With the path restored the procedure compiles with no errors, and the author submits it for review."                                                  |
| 1:28–1:50 | 3.3  | U2 "Record review" (Approve); U3 "Publish version", confirm; version 1.0.0 listed; U1 refused when trying to publish                                                                          | "Time skipped: switching users" · "Author is not publisher" | "A second person reviews it and a third publishes it. The author cannot publish their own procedure. Version 1.0.0 is now a fixed, published version." |

## Beat 4 — Start from the issue; the decision trace (1:50–2:40)

Persona: U1. Source: DEMO-FIXTURES beat 4 and "Checks before recording".

| Time      | Shot | Screen                                                                                                                       | Overlay                                                                    | Narration                                                                                                                                                                                  |
| --------- | ---- | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1:50–2:05 | 4.1  | QR-101 issue panel, "Start qualification": five scope values, criticality high, "Start run"                                  | "Time skipped: typing the scope"                                           | "Back in Jira, the requester starts the qualification for exactly this supplier site, part and revision."                                                                                  |
| 2:05–2:25 | 4.2  | Panel shows the run with route ENHANCED and "LIVE · Jira direct"; the scope chip lists the five values; "Open in workspace"  | "LIVE · Jira direct"                                                       | "ProcedureOS reads the linked Jira records. The open finding NCR-204 matches this site, part and revision, so the route is enhanced."                                                      |
| 2:25–2:40 | 4.3  | Workspace decision trace: NCR-204, Coverage, freshness note (120 s limit); then QR-105 run showing CONTEXT_REVIEW (see note) | "Context is checked for freshness and coverage" · "Unknown scope → review" | "The trace shows which finding applied, how fresh the data is and how much was covered. When the scope can't be resolved, the run stops for review. Unknown is never treated as low risk." |

Capture note: QR-105 routing to CONTEXT_REVIEW from the live NCR-226 record is not verified without the live site (DEMO-FIXTURES, "Pre-record checklist"). Rehearse it; if it does not route to CONTEXT_REVIEW, drop the QR-105 half of shot 4.3 and its last two sentences of narration. `[VERIFY: live QR-105 routing]`

## Beat 5 — Qualifying too early is rejected (2:40–3:10)

Persona: U3. Source: DEMO-FIXTURES beat 5.

| Time      | Shot | Screen                                                                                                                                                                                                                             | Overlay                       | Narration                                                                                                                                                    |
| --------- | ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 2:40–2:55 | 5.1  | Run workspace, Qualification tab: "Qualified with restrictions", rationale, "Record qualification decision", confirm; warning panel "The decision was not recorded" with "Missing obligations: containment" and the correlation ID | "Rejected by the backend"     | "The control owner tries to qualify before containment is done. The server refuses, names the missing obligation, and keeps the attempt in the audit trail." |
| 2:55–3:10 | 5.2  | Jira: set CAPA-88 or NCR-204 to Done, retry; the same panel again                                                                                                                                                                  | "Jira status is not approval" | "Marking the Jira issue Done doesn't change the answer. The control needs the evidence, not the status."                                                     |

## Beat 6 — Evidence, approvals, restricted record (3:10–4:00)

Personas: U1, U2, U3. Source: DEMO-FIXTURES beat 6 and "Sample evidence".

| Time      | Shot | Screen                                                                                                                                                                                          | Overlay                                                                | Narration                                                                                                                                                                                                       |
| --------- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 3:10–3:25 | 6.1  | Evidence tab: U1 submits containment evidence ("Pending review"); U2 accepts it; U2 deciding on their own submission is refused with the independence sentence (if shown)                       | "Time skipped: filling the evidence form"                              | "The requester submits the containment evidence. A different person has to accept it. Nobody reviews their own work."                                                                                           |
| 3:25–3:40 | 6.2  | Approvals tab: U2 quality review, U3 compliance review and restricted disposition; each shows "Your decision (APPROVE) was recorded"; supplier identity evidence and finance approval (montage) | "Time skipped: reviews by two other users"                             | "Independent reviews and approvals follow, each by a different person."                                                                                                                                         |
| 3:40–4:00 | 6.3  | Qualification record: Qualified with restrictions, four restrictions, condition with owner and due date, valid for at most 7 days, "Internal ProcedureOS" authority; amber styling              | "Authority: internal ProcedureOS record — no ERP or purchasing change" | "The result is a restricted qualification: pilot supply only, receiving inspection required, a named quality owner and a follow-up, with an expiry. It is an internal record. No purchasing system is changed." |

## Beat 7 — The SOP changes; version 1.1 (4:00–4:25)

Personas: U1, U2, U3. Source: DEMO-FIXTURES beat 7. The navigation shows Library and Executions according to each user's role, so U1 reaches Sources and the procedure page, and the run workspace is under Executions.

| Time      | Shot | Screen                                                                                                                                                                                                                                                                                                                                      | Overlay                                                        | Narration                                                                                                                                                                                                                       |
| --------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 4:00–4:10 | 7.1  | Sources, under the imported page: "Check for changes" reports "Confluence is at page version N. The last import is version M."; "Import version N"; "What changed from page version M to version N" lists SQ-3.3 and SQ-7.3 as Added and SQ-1.1 as "Edited (same wording)", and "Procedure versions that cite a changed clause" lists 1.0.0 | "Time skipped: SOP edit and review; Confluence events can lag" | "Quality adds a first-article inspection to the SOP. Check for changes finds the new page version, and ProcedureOS shows which clauses changed and which procedure versions cite them. An edit alone is not yet a requirement." |
| 4:10–4:25 | 7.2  | Procedure page, "What changed" 1.0.0 against 1.1.0: Step added, Evidence requirement changed, Effectivity changed; the v1.0.0 run and its record stay unchanged                                                                                                                                                                             | "History unchanged"                                            | "Version 1.1 is reviewed and published, and the comparison shows exactly what changed. The earlier run and its record are not rewritten."                                                                                       |

Not shown, by cut: drift holds, change reviews, the "not a requirement until mapped" state, hold and migration of an in-flight run, and the new-run block on a second site. Do not imply them. For the follow-on run for QR-102 (reaches `inspectFirstArticle`) and QR-104 (standard route), see DEMO-FIXTURES beat 7; show them only if they fit the time.

## End card (4:25–4:35)

| Time      | Shot | Screen   | Overlay                                                                                                                             | Narration                                                                                                               |
| --------- | ---- | -------- | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| 4:25–4:35 | 8.1  | End card | "All data synthetic · No practitioner validation yet · Install and reproduce: see the judge guide" `[VERIFY: S20 register wording]` | "All data is synthetic and no practitioner has validated this yet. The judge guide lists every step to reproduce this." |

This card is the one evaluation statement (S23-DR-035). Until a registered result exists it is the "validation gap" form; do not add a benchmark number.

## Read-through log

The narration is about 410 words for 275 s, so it leaves room for silent screen time. Before rehearsal, read each beat aloud with a stopwatch and note the time here. Cut order if over budget: beat 3 detail, then beat 2, then beat 7 shot 7.1.

| Beat | Planned (s) | Read-through (s) | Note |
| ---- | ----------- | ---------------- | ---- |
| 1    | 30          |                  |      |
| 2    | 30          |                  |      |
| 3    | 50          |                  |      |
| 4    | 50          |                  |      |
| 5    | 30          |                  |      |
| 6    | 50          |                  |      |
| 7    | 25          |                  |      |
| End  | 10          |                  |      |
