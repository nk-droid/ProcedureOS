# Demo fixtures — Northstar (draft)

> **Draft.** This page holds the R1 manual setup for the demo story (PRG-DEC-02). The full guide (S19 design §5.9) is task T19-037.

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

## R1 manual setup (draft)

R1 adds no Jira or Confluence write scopes, so the PM creates the objects by hand. Allow about 45 minutes. You need a Jira and Confluence site (`<your-site>.atlassian.net`), Jira admin and Confluence space admin rights, and an API token for your own account (for step 1 only).

### 1. Confluence page

1. Create the space `NSQ`, named "Northstar Supplier Quality (SYNTHETIC)".
2. Create the page from the storage file with the Confluence REST API, from the repository root:

   ```sh
   SITE=<your-site>.atlassian.net
   AUTH="$ATLASSIAN_EMAIL:$ATLASSIAN_API_TOKEN"   # your account; never commit these values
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

1. Create a **company-managed** project with the key `NSQ` and the name "Northstar Supplier Quality (SYNTHETIC)". Any template whose workflow has To Do and Done works, for example Kanban.
2. Create these custom fields (Settings → Issues → Custom fields) and add them to the NSQ screens. Use the field type **Labels** for ID and state fields, so that JQL can match them exactly with `=` and no options need to be created [VERIFY: SPK-03 Q02].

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

3. Note each field's ID (`customfield_NNNNN`): open the field's menu in the custom field list, or call `GET https://<your-site>.atlassian.net/rest/api/3/field`. The register binding needs them.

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

## Changing the fixtures

1. Edit the YAML under `fixtures/manufacturing/`.
2. Run `pnpm seed jira-csv` if records changed, then `pnpm seed validate`.
3. Commit the regenerated CSV with the records.
