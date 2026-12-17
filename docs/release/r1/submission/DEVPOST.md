# Devpost submission text (draft)

Spec: S23 T23-024. Every capability claim has an HTML comment naming the test file or demo beat that supports it, for the claims audit (T23-026). Paths are relative to the repository root. "Beat N" refers to [DEMO-SCRIPT.md](../../../DEMO-SCRIPT.md). Text between the markers is the submission; the notes after it are not.

<!-- DEVPOST TEXT STARTS -->

## Tagline

ProcedureOS turns a Confluence SOP into a checked, versioned procedure that Jira work runs through, and it refuses to record a supplier qualification until the evidence is in.

<!-- claim: tagline -> beats 2-6; apps/control-plane/test/integration/demo-story.test.ts -->

## The problem

A supplier-quality team keeps its procedure in Confluence and its work in Jira. Quality findings sit in separate records, and nothing connects them when someone decides whether a supplier is safe for one site, part and revision. We state this as a problem we think is common. We have not tested it with practitioners.

<!-- claim: no practitioner validation -> docs/DEMO-SCRIPT.md (end card) -->

## Who it is for

Supplier-quality, procurement and compliance teams. The qualification record that ProcedureOS produces is its own internal record. It does not change an ERP or a purchasing system.

<!-- claim: internal record only -> apps/control-plane/test/integration/demo-story.test.ts (authorityMode INTERNAL_RECORD); beat 6 -->

## What it does

All data in the demo is synthetic (a fictional manufacturer, Northstar). The demo follows one request, to qualify one supplier site for one part and revision.

- **Source to rule.** You import an approved Confluence page, and each clause is shown next to the rule, the evidence and the role it drives, with the page version.
  <!-- claim -> beat 2; apps/control-plane/test/integration/source-import.test.ts; demo-story.test.ts "imports SOP-SQ-001 v1.0" -->
- **A compiler that refuses unsafe procedures.** A draft in which a success path skips the independent quality review fails with a named diagnostic and a suggested fix. The corrected draft compiles with no errors.
  <!-- claim -> beat 3; packages/industry-manufacturing/test/package/compile-failures.test.ts; compile-v1.0.test.ts -->
- **Separate author, reviewer and publisher.** A second person reviews and a third publishes. The author cannot publish their own procedure, and a published version is fixed.
  <!-- claim -> beat 3; demo-story.test.ts "the author cannot publish (SEQ-04)"; apps/control-plane/test/integration/procedure-immutability.test.ts -->
- **Context from Jira changes the route.** Starting from the Jira issue, an open non-conformance that matches the supplier site, part and revision sets the route to enhanced review. The decision trace names the finding and shows how fresh and how complete the data is. When the scope cannot be resolved, the run goes to context review and is not treated as low risk.
  <!-- claim: enhanced route -> beat 4; demo-story.test.ts "starts QR-101; NCR-204 makes the route ENHANCED (SEQ-05)" and "explains the ENHANCED decision" -->
  <!-- claim: unknown scope -> context review -> demo-story.test.ts "routes a run whose scope does not resolve to CONTEXT_REVIEW (SEQ-06)"; beat 4 (live QR-105 routing [VERIFY: live site]) -->
- **A shortcut is rejected.** Recording a qualification before containment is done is refused by the server, with the missing obligation named, and the attempt is kept in the audit trail. Marking the Jira issue Done does not change that.
  <!-- claim: refusal -> beat 5; demo-story.test.ts "refuses the control owner's decision before containment, naming the obligations (SEQ-07)" -->
  <!-- claim: attempt in audit trail -> apps/control-plane/test/integration/audit-coverage.test.ts -->
  <!-- claim: Jira Done does not count -> beat 5 (shown live); packages/industry-manufacturing/test/unit/check-disposition.test.ts -->
- **Independent evidence and approvals, then a restricted result.** Evidence is accepted by someone other than its submitter, approvals come from different people, and the result is a qualification with restrictions: pilot supply, receiving inspection, a named quality owner, a follow-up, and an expiry of at most seven days.
  <!-- claim -> beat 6; demo-story.test.ts "U1 submits the containment evidence and U2, not the submitter, accepts it", "records QUALIFIED_WITH_RESTRICTIONS ...", "shows the restricted record" -->
- **A change to the SOP produces a new version.** On the Sources screen, "Check for changes" reads the page with the signed-in user's own access and reports the newer page version. After you import it, the screen shows which clauses were added or edited and which procedure versions cite a changed clause. Publishing version 1.1 then shows a semantic comparison with 1.0. The published 1.0 version is fixed, and the earlier run and its record are unchanged.
  <!-- claim: check for changes and clause comparison -> apps/web/src/features/sources/__tests__/SourceChanges.test.tsx "checks for changes, imports the newer version, then shows the diff and the affected versions"; apps/control-plane/src/modules/source/domain/match/diff.test.ts "lists an added clause as ADDED and counts the unchanged ones"; beat 7 -->
  <!-- claim: comparison -> packages/industry-manufacturing/test/package/compile-v1.1.test.ts "shows the material semantic diff of the change story"; beat 7 -->
  <!-- claim: earlier version and run unchanged -> beat 7; apps/control-plane/test/integration/procedure-immutability.test.ts "sets the publication columns at publication and never again (P0901)" -->

## How we built it: Forge

The app is a Forge app with a Jira global page and a Jira issue panel, both Custom UI, and a Forge function that calls a remote backend. It reads Jira and Confluence with four read scopes (Jira user, Jira work, Confluence page, Confluence space) and has no write scopes. Remote calls carry the Forge Invocation Token, which the backend verifies against the Forge key set before it accepts them.

<!-- claim: modules and scopes -> apps/forge/manifest.yml (modules: jira:globalPage, jira:issuePanel; scopes read:jira-user, read:jira-work, read:page:confluence, read:space:confluence) -->
<!-- claim: no write scopes -> apps/forge/manifest.yml -->
<!-- claim: FIT verification -> apps/control-plane/src/kernel/fit/verify-fit.test.ts, jwks-cache.test.ts; live round trip [VERIFY: SPK-01] -->
<!-- claim: issue panel -> beat 1, beat 4; apps/web/src/features/issue-panel/__tests__/IssuePanel.test.tsx -->

## How we built it: backend

The control plane is a Node 22 service (Fastify) with PostgreSQL. Tenant data is separated by row-level security, every change goes through a command pipeline that checks permissions and separation of duties and writes an audit record, and work runs on durable jobs. The compiler, procedure language and runtime are pure code with no input or output, so they are tested without a database. Audit records are append-only application records.

<!-- claim: tenant separation -> apps/control-plane/test/integration/s03-cross-tenant.test.ts, integration-tenant-isolation.test.ts -->
<!-- claim: permissions, SoD and audit through the pipeline -> apps/control-plane/test/integration/iam-inv-04-controlled-authz.test.ts, audit-coverage.test.ts -->
<!-- claim: pure packages -> `pnpm deps:check` rules R-DEP-03a to 03d in .dependency-cruiser.cjs; tools/dev/test/deps-rules.test.ts "R-DEP-03a-pure-no-core" -->

## Integrations

Jira (global page, issue panel, linked records read for context) and Confluence (page import) are used in the demo. The decision trace is labeled "LIVE · Jira direct" because context is read from Jira directly in this build.

<!-- claim: Jira and Confluence use -> beats 1, 2, 4; demo-story.test.ts; live run [VERIFY: live site evidence, gate record] -->
<!-- claim: label -> apps/web/src/features/executions/DecisionTracePanel.tsx, contextLabel.ts; beat 4 -->

## Design

Each screen leads with the decision and its reason. A refusal says what is missing, in a sentence, with a reference for the audit trail. A restricted qualification is shown with its restrictions and expiry and is never styled as a plain approval.

<!-- claim -> beats 5 and 6; apps/web/src/features/qualification/__tests__ ; packages/ui-kit/src/selectors/dispositionTone.test.ts -->

## Evaluation

No practitioner has validated ProcedureOS yet. The checks we ran are automated tests on synthetic fixtures; they show the code does what we describe, not that it helps a real team. `[S20 register entry replaces this when one exists]`

<!-- claim: validation gap -> docs/DEMO-SCRIPT.md (end card) -->

## Challenges

Forge platform behavior around remote backends and event timing, and enforcing separation of duties with a small team, both shaped the build. Confluence changes arrive after a delay, so the app picks up an edited page when someone presses "Check for changes" and imports it.

<!-- claim: Confluence delay -> DEMO-FIXTURES Part C beat 7 [VERIFY: SPK-03] -->

## Limitations and roadmap

- Scope of this release: one demo story. Not built: holding or migrating a run already in flight when the SOP changes, a Rovo agent, an MCP server, Teamwork Graph discovery, the dossier export, sandbox comparisons, AI-assisted drafting, a visual designer, and automated demo seeding and reset.
- All data is synthetic. There is no customer data and no production outcome is claimed.
- The qualification is an internal record. It is not a compliance result and it does not change an ERP.
- The app has no write scopes, so the sample data is created by hand.
- No comparison with other products has been done.
- Next: the deferred items above.

<!-- claim: scope list -> docs/INSTALL-JUDGES.md section 15 -->
<!-- claim: no write scopes -> apps/forge/manifest.yml -->

## Try it

Install link: `<JUDGE_INSTALL_LINK>`. Steps and expected screens: [INSTALL-JUDGES.md](../../../INSTALL-JUDGES.md). You need a Jira and Confluence site you administer and three user accounts. The guide gives timings once a non-developer has run it. `[VERIFY: Gate I]`

<!-- claim: setup steps -> docs/INSTALL-JUDGES.md; docs/DEMO-FIXTURES.md -->

## Category and bonuses

Category: Apps for Specialized Industries `[VERIFY: official rules]`. No bonus prize is claimed in this submission.

<!-- claim: no bonus -> docs/release/r1/official-requirements.md OR-10 -->

<!-- DEVPOST TEXT ENDS -->

## Notes for the audit (not part of the submission)

- Word count of the text above must be 900–1,400 for the final version (S23 T23-024). The draft is shorter; extend it only with claims that have an evidence comment, then run `pnpm release:claims-audit`.
- The tagline is under 200 characters.
- Claims that depend on live evidence (the install link, a live round trip, QR-105 routing, beat 7) are marked `[VERIFY]` above and must be removed if the evidence is not there at submission.
- Do not add: first, only, unique, guarantees, compliant, certified, customers, real-time, instantly, Teamwork Graph, Rovo or MCP, unless a passing test or a recorded live run supports them.
