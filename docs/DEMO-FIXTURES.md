# Demo fixtures — Northstar (draft)

This page is the R1 guide for the demo story (PRG-DEC-02, the R1 demo cut). Part A creates the demo data by hand. Part B seeds the ProcedureOS side. Part C is the runbook for the seven story beats. Part D lists the fixture files and how to check them.

All data here is **SYNTHETIC**. Northstar Industrial Systems, Acme Industrial Components, Acma Precision Castings, their sites, parts, lots and records are fictional. Every seeded object carries the suffix "(SYNTHETIC — Northstar demo)" and the label `pos-demo-northstar`. The qualification decision is an internal ProcedureOS record (`INTERNAL_RECORD`); no ERP or purchasing system is changed.

## Identifiers and scopes

The canonical identifiers are in [identifiers.yaml](../fixtures/manufacturing/identifiers.yaml). `pnpm seed validate` fails if any fixture, package file or this page uses an identifier that is not declared there.

| Scope   | Supplier / site / plant / component / revision         | Request | Story beat                                           |
| ------- | ------------------------------------------------------ | ------- | ---------------------------------------------------- |
| SCOPE-A | SUP-ACME / SUP-ACME-SITE-01 / NS-PLANT-01 / BRK-17 / C | QR-101  | NCR-204 applies → `applicableQualityRisk` → ENHANCED |
| SCOPE-B | SUP-ACME / SUP-ACME-SITE-02 / NS-PLANT-01 / BRK-17 / C | QR-104  | NCR-204 excluded (`SITE_MISMATCH`)                   |
| SCOPE-C | SUP-ACME / SUP-ACME-SITE-01 / NS-PLANT-01 / BRK-17 / D | QR-103  | NCR-204 excluded (`REVISION_MISMATCH`)               |
| SCOPE-D | SUP-ACME / SUP-ACME-SITE-01 / NS-PLANT-01 / BRK-22 / A | QR-100  | no finding → STANDARD                                |
| SCOPE-E | SUP-ACME / SUP-ACME-SITE-01 / NS-PLANT-02 / BRK-17 / C | QR-105  | NCR-226 identity unclear → CONTEXT_REVIEW            |

QR-102 requalifies SCOPE-A. The expected applicability of every finding for every scope is in [applicability-matrix.yaml](../fixtures/manufacturing/jira/applicability-matrix.yaml).

## Source page and clause map

- Page: "SOP-SQ-001 Supplier Qualification (SYNTHETIC — Northstar demo)", body [v1.0.storage.xml](../fixtures/manufacturing/sources/confluence/sop-sq-001/v1.0.storage.xml) (Confluence storage format).
- Clause map: [clause-map.v1.0.yaml](../fixtures/manufacturing/sources/confluence/sop-sq-001/clause-map.v1.0.yaml). It lists 24 explicit clauses (SQ-1.1 … SQ-8.1) with anchors `id:SQ-…` and two derived clauses (the SYNTHETIC banner and the owner note).
- Clause IDs are plain heading prefixes such as `SQ-4.5 Open findings …`, which the S04 default clause-ID pattern recognizes (S04-DR-030). The page has no anchor macros: S04 turns macros into unsupported placeholders, and it derives the anchor from the heading.
- Demo beats: SQ-4.5 maps to the rule `applicableQualityRisk`, the obligation `containment` and the role `qualityReviewer`. SQ-4.3 ("Findings for the supplier must be considered") is the planted ambiguity; it opens as UNRESOLVED and a reviewer resolves it to the SQ-4.3.1 semantics.
- Version 1.1: [v1.1.storage.xml](../fixtures/manufacturing/sources/confluence/sop-sq-001/v1.1.storage.xml) and [clause-map.v1.1.yaml](../fixtures/manufacturing/sources/confluence/sop-sq-001/clause-map.v1.1.yaml). It adds SQ-3.3 (first-article inspection) and SQ-7.3 (qualifications in progress), and fixes the SQ-1.1 typo. The fix changes only case and punctuation, so S04 classifies it EDITORIAL. Every other clause is unchanged, and `pnpm seed validate` checks each `change:` value against the two pages.

## Jira register

- Project: [project.yaml](../fixtures/manufacturing/jira/project.yaml). Fields: the profile [jira-quality-register@1.0.0.yaml](../packages/industry-manufacturing/package/register-mappings/jira-quality-register@1.0.0.yaml).
- Records: [records/](../fixtures/manufacturing/jira/records/), exported to [nsq-records.csv](../fixtures/manufacturing/jira/import/nsq-records.csv) by `pnpm seed jira-csv`. Links: [links.yaml](../fixtures/manufacturing/jira/links.yaml). Register queries and their expected results: [jql.yaml](../fixtures/manufacturing/jira/jql.yaml).
- Jira status never feeds a quality fact. CAPA-88 is Done in Jira, but its `POS Effectiveness State` is `PENDING_VERIFICATION`, so the effectiveness stays unverified (SQ-4.6).

# Part A. Create the Atlassian data by hand

R1 adds no Jira or Confluence write scopes, so the PM creates the objects by hand. Allow about 45 minutes. You need a Jira and Confluence site (`<your-site>.atlassian.net`), Jira admin and Confluence space admin rights, and an API token for your own account (for step 1 only).

### 1. Confluence page

1. Create the space `NSQ`, named "Northstar Supplier Quality (SYNTHETIC)".
2. Create the page from the storage file with the Confluence REST API, from the repository root. First set `ATLASSIAN_EMAIL` and `ATLASSIAN_API_TOKEN` for your own account in the shell, never in a file in the repository. The block has no inline comments, because zsh runs `#` as a command unless `interactive_comments` is set:

   ```sh
   SITE=<your-site>.atlassian.net
   AUTH="$ATLASSIAN_EMAIL:$ATLASSIAN_API_TOKEN"
   SPACE_ID=$(curl -s -u "$AUTH" "https://$SITE/wiki/api/v2/spaces?keys=NSQ" | jq -r '.results[0].id')
   jq -n --arg space "$SPACE_ID" \
     --arg title "SOP-SQ-001 Supplier Qualification (SYNTHETIC — Northstar demo)" \
     --rawfile body fixtures/manufacturing/sources/confluence/sop-sq-001/v1.0.storage.xml \
     '{spaceId: $space, status: "current", title: $title, body: {representation: "storage", value: $body}}' |
     curl -s -u "$AUTH" -H 'Content-Type: application/json' -X POST \
       "https://$SITE/wiki/api/v2/pages" --data @- | jq '{id, version: .version.number}'
   ```

3. Note the page ID and version. Open the page: it shows an info panel with the SYNTHETIC banner, sections 1–8 and the headings `SQ-1.1` … `SQ-8.1`.
4. Do not edit the page. The v1.1 edit is the change story (Tier 1b), with its own steps.

Whether the importer reads this page as ADF or storage format, the clause headings must survive unchanged [VERIFY: SPK-03 Q10].

### 2. Jira project and fields

1. Create a **company-managed** project with the key `NSQ` and the name "Northstar Supplier Quality (SYNTHETIC)". Any template whose workflow has statuses in the To Do and Done categories works, for example Kanban (its "Selected for Development" or "Backlog" counts as To Do; ProcedureOS does not use the status for facts).
2. Create these custom fields (Settings → Issues → Custom fields), each with **exactly** the name below (same capitals, spaces and hyphen; one field per name, no duplicates) and add them to the NSQ screens. Use the field type **Labels** for ID and state fields, so that JQL can match them exactly with `=` and no options need to be created [VERIFY: SPK-03 Q02].

   | Field name                    | Type       | Needed for the story           |
   | ----------------------------- | ---------- | ------------------------------ |
   | POS Record Type               | Labels     | yes                            |
   | POS Supplier ID               | Labels     | yes                            |
   | POS Supplier Site ID          | Labels     | yes                            |
   | POS Receiving Plant ID        | Labels     | yes                            |
   | POS Component ID              | Labels     | yes                            |
   | POS Component Revision        | Labels     | yes                            |
   | POS Supplier Display Text     | Short text | yes (NCR-226)                  |
   | POS Batch IDs                 | Labels     | yes                            |
   | POS Severity                  | Labels     | yes                            |
   | POS Non-Waivable              | Labels     | yes                            |
   | POS Disposition State         | Labels     | yes                            |
   | POS Containment State         | Labels     | yes                            |
   | POS Corrective Action State   | Labels     | yes                            |
   | POS Effectiveness State       | Labels     | yes                            |
   | POS Declared Criticality      | Labels     | yes                            |
   | POS Supersedes Request        | Short text | requalification (QR-102) only  |
   | POS Root Cause Hypothesis     | Paragraph  | optional (also in description) |
   | POS Containment Actions       | Paragraph  | optional (also in description) |
   | POS Corrective Actions        | Paragraph  | optional (also in description) |
   | POS Preventive Actions        | Paragraph  | optional (also in description) |
   | POS Effectiveness Method      | Labels     | optional (also in description) |
   | POS Effectiveness Window Days | Number     | optional (also in description) |

3. You do not need the field IDs (`customfield_NNNNN`): ProcedureOS reads the site's field list (`GET /rest/api/3/field`) as the signed-in user and finds each field by its exact name, and the project by the key `NSQ`. It caches the answer for 10 minutes. A name that is missing, misspelled or used by two fields, or a project key other than `NSQ`, makes the register unknown for that run (route CONTEXT_REVIEW) and names the field in the decision trace. Fix the name and start the run again.

### 3. Import the records

1. Import [nsq-records.csv](../fixtures/manufacturing/jira/import/nsq-records.csv) into NSQ (Settings → System → External System Import → CSV, UTF-8, comma delimiter).
2. Map the columns: `Summary`, `Issue Type`, `Status` and `Description` to the fields of the same name, both `Labels` columns to Labels, every `POS …` column to the custom field of the same name, and `Issue Id` to Issue Id.
3. Check the result: 11 issues, each summary starting with its fixture key (QR-100 … QR-105, INSP-311, NCR-204, CAPA-88, NCR-219, NCR-226). CAPA-88 must be Done; if the importer did not set the status, move it to Done by hand [VERIFY: SPK-03 Q02].
4. On QR-102, set `POS Supersedes Request` to the Jira key of QR-101.
5. Write down the Jira key of each fixture key. The demo refers to issues by fixture key; Jira assigns its own keys.

### 4. Create the links

Create these 9 links on the issues (Link issue → type → target):

| From     | Link type  | To      |
| -------- | ---------- | ------- |
| QR-101   | relates to | NCR-204 |
| QR-101   | relates to | NCR-219 |
| QR-102   | relates to | NCR-204 |
| QR-103   | relates to | NCR-204 |
| QR-103   | relates to | NCR-219 |
| QR-104   | relates to | NCR-204 |
| QR-105   | relates to | NCR-226 |
| INSP-311 | causes     | NCR-204 |
| NCR-204  | relates to | CAPA-88 |

If the site has no "causes" link type, use "relates to" [VERIFY: SPK-03 Q02].

### 5. Check with JQL

In Jira issue search, these must return exactly the listed issues:

- `project = NSQ AND "POS Record Type" in ("NCR", "INCOMING_INSPECTION") AND "POS Supplier Site ID" = "SUP-ACME-SITE-01" AND "POS Component ID" = "BRK-17"` → INSP-311 and NCR-204.
- `project = NSQ AND "POS Record Type" = "CAPA" AND issue in linkedIssues("<Jira key of NCR-204>")` → CAPA-88.
- `labels = pos-demo-northstar` → all 11 issues.

**Pre-record check:** open QR-101 in the ProcedureOS workspace and see "LIVE · Jira direct" with NCR-204 found (route ENHANCED); if not, check that issue security is verified (Part C, "Before you start"), then that no field name above is wrong or duplicated.

### 6. SOP v1.1 (change story, Tier 1b)

Do this only when the demo reaches the change story. Replace the page body with v1.1, keeping the page ID from step 1:

```sh
PAGE_ID=<page id from step 1>
VERSION=$(curl -s -u "$AUTH" "https://$SITE/wiki/api/v2/pages/$PAGE_ID" | jq '.version.number')
jq -n --arg id "$PAGE_ID" --argjson next "$((VERSION + 1))" \
  --arg title "SOP-SQ-001 Supplier Qualification (SYNTHETIC — Northstar demo)" \
  --rawfile body fixtures/manufacturing/sources/confluence/sop-sq-001/v1.1.storage.xml \
  '{id: $id, status: "current", title: $title, version: {number: $next, message: "SOP v1.1"}, body: {representation: "storage", value: $body}}' |
  curl -s -u "$AUTH" -H 'Content-Type: application/json' -X PUT \
    "https://$SITE/wiki/api/v2/pages/$PAGE_ID" --data @- | jq '{id, version: .version.number}'
```

The page then shows the new headings SQ-3.3 and SQ-7.3, and SQ-1.1 reads "supplier site … receiving plant." with one period.

### Not in R1

Supplier profile records (SUP-ACME, SUP-ACMA), QR-106 and NCR-228 (issue security, Standard plan), and NCR-301 are `DEFERRED(R2, PRG-DEC-02)`. Automated seeding and reset (T19-027–T19-031) are deferred too.

# Part B. Seed the ProcedureOS side

The ProcedureOS side of the demo is the platform roles of the personas, the role mappings that the procedure binds (`role-mapping:<key>`) and the one reviewed subject mapping of the Jira register. Everything else is done live in the demo: the procedure is authored, compiled, reviewed and published in the product, and no run, approval or publication is ever seeded.

## Reference procedure and package

- Procedure v1.0.0: [1.0.0.pdl.yaml](../packages/industry-manufacturing/package/procedures/scoped-supplier-qualification/1.0.0.pdl.yaml), 23 nodes. v1.1.0: [1.1.0.pdl.yaml](../packages/industry-manufacturing/package/procedures/scoped-supplier-qualification/1.1.0.pdl.yaml), 24 nodes. Both are acyclic and sequential (the R1 compiler has no loops or parallel branches). Every routing rule has `onUnknown` → `CONTEXT_REVIEW`.
- Evidence contracts: [package/evidence/](../packages/industry-manufacturing/package/evidence/). v1.1.0 adds `first-article-inspection@1.1.0` (no form; forms are cut).
- v1.0.0 compiles with 0 errors; the only diagnostic is the accepted `INFO IMPORT_INTEGRITY_DEFERRED` (integrity is recorded at publication; there is no lockfile in R1). v1.1.0 does the same. Both are covered by tests in `packages/industry-manufacturing/test/package/`.
- Version 1.1.0 differs from 1.0.0 by clause SQ-3.3 (obligation `firstArticleInspection`, node `inspectFirstArticle` and its evidence contract, all on the ENHANCED route), the `changeResponsePolicy` revision for clause SQ-7.3, and an effectivity of `effectiveFrom: 2026-12-20T00:00:00Z`. Every v1.0.0 node and obligation keeps its ID.
- The compiler's semantic diff of v1.0.0 → v1.1.0 is material and shows `OBLIGATION_CHANGED`, `EVIDENCE_CHANGED` (`first-article-inspection`), `NODE_ADDED` (`inspectFirstArticle`) and `EFFECTIVITY_CHANGED`.

## Personas and role mappings

[role-profiles.yaml](../fixtures/manufacturing/mappings/role-profiles.yaml) defines the personas, the separation-of-duties pairs and two profiles. Use **COMPACT_3** (three users) for the video; FULL_8 is for the full cast.

| Persona (COMPACT_3)                                             | User | Role mapping                                |
| --------------------------------------------------------------- | ---- | ------------------------------------------- |
| Procurement Requester                                           | U1   | `procurement`                               |
| Procedure Author                                                | U1   | (platform role: author)                     |
| Supplier Quality Reviewer, Finance Approver, Procedure Reviewer | U2   | `supplier-quality`, `finance-approvers`     |
| Compliance Reviewer, Qualification Control Owner, Publisher     | U3   | `compliance`, `qualification-control-owner` |

`pnpm seed validate` checks that no separation-of-duties pair shares a user. Two consequences matter on camera: the author (U1) cannot publish (U3 does), and the quality reviewer (U2) cannot approve the restricted disposition (U3 does).

Bind U1–U3 to three real accounts of your demo site (use accounts you control; never commit their IDs). The seed command below assigns their platform roles: U1 author, owner and PARTICIPANT (performs steps and submits evidence); U2 procedure reviewer and APPROVER (assesses evidence, approves quality review and finance; an APPROVER reads only the runs it takes part in: evidence awaiting its review, a step assigned to it, or evidence it assessed); U3 publisher, control owner and APPROVER (approves compliance and the restricted disposition, records the qualification decision). U1 gets no APPROVER grant, and separation of duties is still enforced when a decision is made (the requester cannot approve their own request; the quality reviewer cannot approve the restricted disposition).

## Seed steps

`pnpm seed procedureos-plan` prints the setup commands as JSON. It is a dry run: it calls nothing, and no Atlassian API. Put the tenant, the tenant administrator and the persona accounts in a local file outside the repository. `tenantId` is the demo tenant's ID (`tenants.id`, after the app's first request or install), `admin` is the Atlassian account that claimed administration, and every person must have opened ProcedureOS once so that the tenant's directory knows the account:

```sh
echo '{"tenantId": "<tnt_...>", "admin": "<account-id-0>", "U1": "<account-id-1>", "U2": "<account-id-2>", "U3": "<account-id-3>"}' > ~/northstar-accounts.json
pnpm seed procedureos-plan --profile COMPACT_3 --accounts ~/northstar-accounts.json
```

To apply the plan, run it against the control plane's database (`DATABASE_URL_APP` and `DATABASE_URL_KERNEL` from `.env.local` or the shell; the migrations must be applied):

```sh
pnpm --filter @procedureos/control-plane seed:demo --accounts ~/northstar-accounts.json
```

Add `--dry-run` to print the plan instead and `--profile FULL_8` for the full cast. The command sends each step through the real command pipeline in its own process (authorization, separation of duties, audit and outbox), as the person the step names. It makes no HTTP, Forge or Atlassian call. It prints one line per step (`DONE`, `FAILED` with the code, or `BLOCKED`) and stops at the first failure; exit code 0 means every step is done.

The plan has these steps, in order (COMPACT_3):

| Steps | Command                                       | Sent by            |
| ----- | --------------------------------------------- | ------------------ |
| 4     | `assignRole` (platform roles of U1, U2, U3)   | administrator      |
| 5     | `createRoleMapping` (one per mapping)         | administrator      |
| 5     | `addRoleMappingMember` (per persona account)  | administrator      |
| 1     | `proposeSubjectMapping` ("Acme Site A")       | U1 (author)        |
| 1     | `reviewSubjectMapping` (the reviewed mapping) | U3 (control owner) |

Each step has a fixed idempotency key (`seed:northstar:…`), so running the command twice changes nothing. The plan never publishes, starts a run or approves anything, so after seeding the tenant has no procedure version and no execution. Two things are left out on purpose. The 13 stable-ID mappings of the fixture need no step: a stable-ID value is its own canonical ID (S05-DR-052), so no mapping row is created for it. There is no `enableIndustryPackage` step: that command (T19-010) does not exist and nothing in the control plane checks package installation, so it would change nothing.

The reviewed mapping maps the display text "Acme Site A" to SUP-ACME-SITE-01. Its reviewer must not be the proposer (separation of duties, enforced by the command), so U1 proposes it and U3 reviews it.

# Part C. Run the demo story

Rehearse on a throwaway copy of the data; the real take needs the page at v1.0 and every run fresh (see "Reset" below).

## Before you start

1. Part A is complete (11 issues, 9 links, JQL checks pass, page at v1.0) and the Forge app is installed on the site.
2. Part B is done and the three personas can sign in.
3. `pnpm seed validate` and `pnpm docs:check` pass on the commit you demo from.
4. U1, who administers Jira, opens Admin → Source settings and presses "Verify issue security". Both registers read "No scheme (verified)". Without this step every register's coverage is unknown (`ISSUE_SECURITY_UNVERIFIED`) and QR-101 routes to CONTEXT_REVIEW. Someone who is not a Jira administrator is refused: Jira lets only administrators read issue-security schemes.

## The seven beats

Each beat names the person who does it and the screen. Persona keys are in Part B (U1 requester and author, U2 quality reviewer and finance approver, U3 publisher and control owner). U2 holds no tenant-wide read: U2 sees the run (issue panel, run list, workspace) once it takes part in it, that is from U1's containment submission on (evidence awaiting U2's review), and keeps it after reviewing and approving; before that the run is hidden from U2. U1 reads and lists the runs they started; U3 (control owner) reads and lists every run.

| #   | Beat                                   | Who, where, do                                                                                                                                                                                                                                                                                                                                                                                                                                       | Expected                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --- | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Jira QR-101 with the issue panel       | U1, Jira issue with the fixture key QR-101, ProcedureOS panel. Before a run exists the panel shows "No runs for this issue" and "Start qualification"; the scope chip appears once the run of beat 4 is linked, so record the chip after beat 4.                                                                                                                                                                                                     | After beat 4 the panel lists the run with the chip for SCOPE-A (Supplier SUP-ACME, Supplier site SUP-ACME-SITE-01, Receiving plant NS-PLANT-01, Component BRK-17, Component revision C).                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 2   | Import the SOP; clause beside its rule | U1, Sources screen, "Import a Confluence page": paste the page ID, press "Import page". Open the source and the clause SQ-4.5.                                                                                                                                                                                                                                                                                                                       | "Imported page version N with 27 clauses" (the explicit clauses plus the derived ones, as counted on the live import); the page version is shown. After the procedure of beat 3 is compiled, SQ-4.5 shows Rule `applicableQualityRisk`, Obligation `containment` and Role. There is no screen to resolve the SQ-4.3 ambiguity in R1: skip it.                                                                                                                                                                                                                                                                               |
| 3   | Compile; diagnostic before the fix     | U1, Procedures screen, "Create a procedure from a draft": key `manufacturing.scoped-supplier-qualification`, a name, paste the output of `pnpm seed cf-draft CF-UNAUTHORIZED-SUCCESS-PATH`, press "Check draft". Then paste v1.0.0 (the file in Part B) and press "Check draft" again, enter version 1.0.0 and release notes, press "Submit for review". U2, procedure detail, "Record review" (Approve). U3, same page, "Publish version", confirm. | The failing draft shows its ERROR rows with "Suggested fix". The v1.0.0 draft shows "No errors. The procedure compiles." and the submit form. After submit the procedure page lists version 1.0.0; after U3 publishes, the badge reads published. U1 pressing "Publish version" is refused ("You do not have permission to do this"): U1 holds no publisher role, because authoring and publishing are separate duties.                                                                                                                                                                                                     |
| 4   | Start from QR-101                      | U1, issue panel, "Start qualification": type the five scope values of SCOPE-A, choose Declared criticality `high`, press "Start run". Press "Open in workspace" on the run. For QR-105 do the same on the QR-105 issue with the SCOPE-E values.                                                                                                                                                                                                      | The panel shows the run, route ENHANCED, "LIVE · Jira direct". In the workspace the decision trace shows freshness (120 s limit) and coverage. QR-105: route CONTEXT_REVIEW if the live register leaves NCR-226 unresolved (verify on rehearsal).                                                                                                                                                                                                                                                                                                                                                                           |
| 5   | Qualify before containment             | U3, run workspace, Qualification tab (the decision form is offered while the step is still locked): choose "Qualified with restrictions", write a rationale, "Record qualification decision", confirm. Then set CAPA-88 or NCR-204 to Done in Jira and try again.                                                                                                                                                                                    | The panel "The decision was not recorded" lists the missing obligations (for example `containment`) and the correlation ID; the attempt is in the audit trail. Jira Done does not change it.                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 6   | Evidence, approvals, qualification     | U1 submits the containment evidence (Evidence tab, sample below). U2 accepts it. U2 approves the quality review, U3 the compliance review and the restricted disposition (Approvals tab). U1 submits the supplier identity evidence, U3 accepts it, U2 gives the finance approval. U3 records the decision (Qualification tab, with the follow-up case and the owner).                                                                               | "Qualification record": `QUALIFIED_WITH_RESTRICTIONS`, four restrictions (permitted use, receiving inspection, named quality owner, effectiveness follow-up), the condition with its owner and due date, valid at most 7 days, internal record, no green badge. U2 trying to record the decision is refused: "You gave one of the independent reviews".                                                                                                                                                                                                                                                                     |
| 7   | SOP edited; drift; v1.1 published      | Tier 1b. Apply v1.1 to the Confluence page (Part A §6). U1, Sources screen, under the imported page: press "Check for changes" (the page is read with U1's own access), then "Import version N" (the new page version). The screen then compares the two versions. Next, U1 drafts v1.1.0 in the form of beat 3, U2 reviews, U3 publishes, then on the procedure page use "What changed" to compare 1.0.0 with 1.1.0.                                | After "Check for changes": "Confluence is at page version N. The last import is version M." After the import: "What changed from page version M to version N" lists SQ-3.3 and SQ-7.3 as Added and SQ-1.1 as "Edited (same wording)", and "Procedure versions that cite a changed clause" lists 1.0.0 as citing SQ-1.1 (the added clauses are "not cited by any procedure version yet"). "What changed" for 1.0.0 against 1.1.0 then shows the material changes (see Part B). The v1.0.0 run and record are unchanged. Not shown by any screen: drift holds, change reviews and the "not a requirement until mapped" state. |

For beat 7 start a new run for QR-102 (SCOPE-A, requalification): under v1.1.0 it reaches the node `inspectFirstArticle` after containment. A run for QR-104 (SCOPE-B) takes the STANDARD route and has no first-article inspection.

## Diagnostic before the fix (beat 3)

Two compile-failure fixtures are in [compile-failures/](../fixtures/manufacturing/compile-failures/). Each is a one-line edit of v1.0.0 with the expected diagnostics. Print the full draft with `pnpm seed cf-draft <key>` and paste it into the editor.

| Fixture                      | What is wrong                                                         | Diagnostic (ERROR) and suggested fix                                                                                                                       | Fix                                           |
| ---------------------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| CF-UNAUTHORIZED-SUCCESS-PATH | A success path skips the independent quality review (clause SQ-5.2).  | `OBLIGATION_UNSATISFIABLE` at `/obligations/independentQuality/node`: make "qualityReview" reachable from every activation point. Also `NODE_UNREACHABLE`. | Restore the transition t18 to qualityReview.  |
| CF-UNREACHABLE-UNKNOWN       | A review outcome (DEFER) has no transition, so a run could get stuck. | `OUTCOME_UNHANDLED` at `/steps/2`: add a transition from "scopeIdentityReview" with "on: DEFER".                                                           | Add t38 to endScopeUnresolved, or drop DEFER. |

CF-UNAUTHORIZED-SUCCESS-PATH is the better one on camera: a judge sees at a glance that a path would qualify a supplier without the independent review. The test `compile-failures.test.ts` asserts these codes, and that undoing the edit compiles with 0 errors.

## Sample evidence (beat 6)

The evidence form takes name and value pairs. A whole number or true/false is sent as such; a value that starts with `[`, `{` or `"` is read as JSON, so write lists as `["LOT-2611-047"]` and a decimal as `"240"` (in quotes, the contract wants text). Containment example: `findingRefs` = `["jira:issue:10204"]` (the Jira issue ID of NCR-204), `suspectBatchIds` = `["LOT-2611-047"]`, `quarantinedQuantity` = `"480"`, `containmentStatus` = `CONTAINED`, `containmentEffectiveAt` = a time before now such as `2026-12-15T08:00:00.000Z`. Supplier identity needs `documents` as a JSON list of three documents (see the contract file). All values are SYNTHETIC. The contracts require the exact scope, so the scope fields below must equal SCOPE-A. Use the account IDs of your personas where an account is asked for.

| Contract                                                   | Values                                                                                                                                                                                                                                                               |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scoped-containment`                                       | scope SCOPE-A; finding refs NCR-204; containment actions "Sorted and quarantined LOT-2611-047 at the receiving plant."; suspect batches LOT-2611-047; quarantined quantity 480; effective at a time before now; status CONTAINED; a sort inspection report reference |
| `first-article-inspection` (v1.1.0)                        | scope SCOPE-A; an inspection report reference; drawing number and revision; checklist revision; at least one gauge calibration reference; inspected at a time before now; result CONFORMING                                                                          |
| `restricted-disposition`                                   | scope SCOPE-A; permitted use PILOT_SUPPLY_ONLY; receiving inspection required; named quality owner U2; validity 7 days; open findings NCR-204; follow-up case CAPA-88 with owner U3 and a due date; breach policy HOLD_AND_REQUALIFY; a rationale                    |
| `quality-review`, `compliance-review`, `supplier-identity` | See the contract files; the fields are listed with their types and limits.                                                                                                                                                                                           |

Decision form (beat 6, U3, Qualification tab): "Qualified with restrictions"; "Receiving inspection plan reference" `RIP-BRK-17-C`; "Named quality owner (account ID)" the Atlassian account ID of U2; "Follow-up case" the numeric Jira issue ID of the CAPA-88 issue (not its key; read it from `https://<your-site>.atlassian.net/rest/api/3/issue/<key>?fields=summary` while signed in, the `id` field); a rationale of at least 10 characters. Leave "Valid until" empty for the policy maximum of 7 days. Without the follow-up case the server refuses with "The ongoing condition has no follow-up case".

The evidence must not be submitted and accepted by the same user, and the reviewer must hold the contract's role mapping.

## Reset between rehearsals

- ProcedureOS: use a fresh demo tenant per take, or a fresh database; there is no reset command in R1 (T19-031 is deferred).
- Jira: delete the issues with `labels = pos-demo-northstar` and import the CSV again; re-create the 9 links.
- Confluence: page versions cannot be removed. For the recording, use a new page created from the v1.0 file and apply v1.1 only when beat 7 starts. Page titles are unique in a space, so rename the old page (for example add "(retired)") before creating the new one with the same title.

## Checks before recording

- Beat 4: QR-101 gives ENHANCED; QR-100 gives STANDARD; QR-103 and QR-104 exclude NCR-204 (`REVISION_MISMATCH`, `SITE_MISMATCH`); QR-105 gives CONTEXT_REVIEW. The per-finding expectations for every scope are in [applicability-matrix.yaml](../fixtures/manufacturing/jira/applicability-matrix.yaml).
- The context must be fresh when the run starts and again at the decision: refresh it if the first beat was more than two minutes earlier (the 120-second limit is a SYNTHETIC sample value).
- Beat 7: do not edit the page before the story reaches it.

## Pre-record checklist

Tick each line on the rehearsal and again before the take. "Proof" is the exact text or element on screen. Errors read as sentences; a raw code on screen is a defect.

| Beat | Persona    | Proof on screen that the beat worked                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1    | U1         | Issue panel on QR-101: the "Start qualification" form before the run; after beat 4 a run row with the scope chip listing the five SCOPE-A values.                                                                                                                                                                                                                                                                                                            |
| 2    | U1         | Sources: "Imported page version N with 27 clauses" (a repeat reads "was already imported"); the clause SQ-4.5 with Rule, Obligation and Role under "Clauses and where they are used".                                                                                                                                                                                                                                                                        |
| 3    | U1, U2, U3 | Failing draft: table "Compile diagnostics" with code `OBLIGATION_UNSATISFIABLE` and a suggested fix. Fixed draft: "No errors. The procedure compiles." Version 1.0.0 published by U3; U1 refused.                                                                                                                                                                                                                                                            |
| 4    | U1         | Run row with route ENHANCED and "LIVE · Jira direct"; the trace names NCR-204, Coverage and the freshness note; QR-105 shows CONTEXT_REVIEW (verify live, see below).                                                                                                                                                                                                                                                                                        |
| 5    | U3         | Warning panel "The decision was not recorded" with "Missing obligations:" and `containment`; after the Jira transition to Done the same panel again.                                                                                                                                                                                                                                                                                                         |
| 6    | U1, U2, U3 | Evidence shows "Pending review" then accepted; each approval shows "Your decision (APPROVE) was recorded"; the Qualification record shows Qualified with restrictions, 4 restrictions, Due date and owner of the condition, "Internal ProcedureOS". U2 deciding is refused with the independence sentence.                                                                                                                                                   |
| 7    | U1, U2, U3 | Sources: "Confluence is at page version N. The last import is version M." after "Check for changes"; after "Import version N", "What changed from page version M to version N" lists SQ-3.3 and SQ-7.3 as Added and SQ-1.1 as "Edited (same wording)", and 1.0.0 under "Procedure versions that cite a changed clause". Then "What changed" for 1.0.0 against 1.1.0 lists a material change (Step added, Evidence requirement changed, Effectivity changed). |

Not verified without the live site: that QR-105 with SCOPE-E typed in full routes to CONTEXT_REVIEW from the NCR-226 record (the automated story only covers a request with no supplier site, and the form cannot send a blank scope value); that Jira returns the CAPA-88 issue ID you typed; the Forge panel rendering itself.

# Part D. Fixture files and checks

## Changing the fixtures

1. Edit the YAML under `fixtures/manufacturing/`.
2. Run `pnpm seed jira-csv` if records changed, then `pnpm seed validate`.
3. Commit the regenerated CSV with the records.

Commands: `pnpm seed validate` (identifiers, clause maps, Jira records, mappings), `pnpm seed jira-csv`, `pnpm seed cf-draft <key>`, `pnpm seed procedureos-plan`. Run `pnpm turbo run build --filter=@procedureos/industry-manufacturing` once first, because the seed tool reads the built package.
