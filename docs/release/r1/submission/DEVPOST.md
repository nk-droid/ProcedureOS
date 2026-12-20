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
- **Context from Jira changes the route.** Starting from the Jira issue, an open non-conformance that matches the supplier site, part and revision sets the route to enhanced review. The decision trace names the finding and shows how fresh and how complete the data is. If the scope cannot be resolved, the run goes to context review.
  <!-- claim: enhanced route -> beat 4; demo-story.test.ts "starts QR-101; NCR-204 makes the route ENHANCED (SEQ-05)" and "explains the ENHANCED decision" -->
  <!-- claim: unknown scope -> context review -> demo-story.test.ts "routes a run whose scope does not resolve to CONTEXT_REVIEW (SEQ-06)"; beat 4 (live QR-105 routing [VERIFY: live site]) -->
- **A shortcut is rejected.** Recording a qualification before containment is done is refused by the server, with the missing obligation named, and the attempt is kept in the audit trail. Marking the Jira issue Done does not change that.
  <!-- claim: refusal -> beat 5; demo-story.test.ts "refuses the control owner's decision before containment, naming the obligations (SEQ-07)" -->
  <!-- claim: attempt in audit trail -> apps/control-plane/test/integration/audit-coverage.test.ts -->
  <!-- claim: Jira Done does not count -> beat 5 (shown live); packages/industry-manufacturing/test/unit/check-disposition.test.ts -->
- **Independent evidence and approvals, then a restricted result.** Evidence is accepted by someone other than its submitter, approvals come from different people, and the result is a qualification with restrictions: pilot supply, receiving inspection, a named quality owner, a follow-up, and an expiry of at most seven days.
  <!-- claim -> beat 6; demo-story.test.ts "U1 submits the containment evidence and U2, not the submitter, accepts it", "records QUALIFIED_WITH_RESTRICTIONS ...", "shows the restricted record" -->
- **Each person sees the runs they take part in.** The run list shows a participant their own runs, a register-wide reader every run, and nothing to anyone else. A reviewer can open a run once evidence waits for their review.
  <!-- claim: run visibility -> apps/control-plane/test/integration/run-participants.test.ts "lists every run for a register-wide reader, the runs they take part in for a participant, none for anyone else", "lets the reviewer of evidence awaiting review read the run, and keeps it after assessing" -->
- **Decisions on outdated facts are refused.** If a fact that drives the route changes while a decision is pending, a decision sent against the old facts is refused as superseded, and the approver decides again on the current facts. Context read from Jira also expires, and the check then fails until it is read again.
  <!-- claim: superseded decision -> apps/control-plane/test/integration/runtime-commands.test.ts "supersedes on a changed material fact: old revisions are DECISION_SUPERSEDED"; apps/control-plane/test/integration/work-decide-approval.test.ts "refuses a stale client after the checkpoint supersedes the decision, then accepts" -->
  <!-- claim: context freshness -> apps/control-plane/test/integration/context-resolve.fixtures.test.ts "passes before fresh_until, is CONTEXT_STALE after, and a re-resolve is fresh (S05-AC-015)" -->
- **A change to the SOP produces a new version.** On the Sources screen, "Check for changes" reads the page with the signed-in user's own access and reports the newer page version. After you import it, the screen shows which clauses were added or edited and which procedure versions cite a changed clause. Publishing version 1.1 then shows a semantic comparison with 1.0. The published 1.0 version is fixed, and the earlier run and its record are unchanged.
  <!-- claim: check for changes and clause comparison -> apps/web/src/features/sources/__tests__/SourceChanges.test.tsx "checks for changes, imports the newer version, then shows the diff and the affected versions"; apps/control-plane/src/modules/source/domain/match/diff.test.ts "lists an added clause as ADDED and counts the unchanged ones"; beat 7 -->
  <!-- claim: comparison -> packages/industry-manufacturing/test/package/compile-v1.1.test.ts "shows the material semantic diff of the change story"; beat 7 -->
  <!-- claim: earlier version and run unchanged -> beat 7; apps/control-plane/test/integration/procedure-immutability.test.ts "sets the publication columns at publication and never again (P0901)" -->

- **An agent that explains and never approves.** In Rovo chat, the ProcedureOS guide answers "why did this get the enhanced route?" with the rule, the Jira records behind it and the SOP clauses. It also says what blocks a decision and who must act, where a clause is used, and what changed in an SOP. It sees what the person asking may see. Asked to approve something, it declines, and the server refuses every approval or decision command from an agent.
  <!-- claim: agent answers -> apps/control-plane/test/integration/agent-gateway.test.ts "explain-route: the route, the rules that fired and the facts behind them", "open-obligations: what is open, what it needs and who must act", "trace-clause: where a clause is used, with a short excerpt", "sop-changes: after a second import, what was added, removed and reworded"; live session recorded in docs/ADR/spikes/SPK-05-rovo-mcp.md -->
  <!-- claim: agent access and refusal -> apps/control-plane/test/integration/agent-gateway.test.ts "gets DENIED where the user may not act, and nothing about what it may not see", "is refused every controlled command by the command bus, whoever it acts for" -->
- **A model drafts, code checks, people approve.** A model can propose a procedure from the SOP. Every proposed item must cite a clause; code checks each citation, compiles the result and sends compiler errors back for repair. The author corrects the draft in the app, step by step or as text, checks it and sends it to the same review.
  <!-- claim: drafter -> apps/control-plane/test/integration/extraction-drafting.test.ts "drafts with the model, grounded in the imported clauses", "falls back to the skeleton once the daily allowance is used"; apps/web/src/features/procedures/__tests__/DraftEditor.test.tsx "shows what the AI proposed and what still needs a person", "saves an edited step and checks it, then submits that revision for review", "edits the full text and hides the submission once the text changes again" -->
- **A sample workspace for one person.** One button creates a separate workspace with synthetic data and three fictional people to act as, so one person can follow the story and still meet the separation-of-duties refusals. The agent answers about it too, read-only.
  <!-- claim: sample workspace -> apps/control-plane/test/integration/sample-workspace.test.ts "loads within a request, through the command bus, without one Atlassian call", "4. the personas finish QR-101; SoD refuses the reviewer’s own decision", "explains a sample run, its finding and its clauses, without one Atlassian call", "starts no draft there, and the live workspace only points to it" -->

## How we built it: Forge

The app is a Forge app with a Jira global page and a Jira issue panel, both Custom UI, and a remote backend. A Rovo agent has five actions on the same backend, and the same actions are declared as an MCP server (a Forge Preview module). It reads Jira and Confluence with four read scopes (Jira user, Jira work, Confluence page, Confluence space) and has no write scopes. Remote calls carry the Forge Invocation Token, which the backend verifies against the Forge key set before it accepts them.

<!-- claim: modules and scopes -> apps/forge/manifest.yml (modules: jira:globalPage, jira:issuePanel, rovo:agent, action, rovo:mcp; scopes read:jira-user, read:jira-work, read:page:confluence, read:space:confluence) -->
<!-- claim: no write scopes -> apps/forge/manifest.yml -->
<!-- claim: FIT verification -> apps/control-plane/src/kernel/fit/verify-fit.test.ts, jwks-cache.test.ts; live round trip [VERIFY: SPK-01] -->
<!-- claim: issue panel -> beat 1, beat 4; apps/web/src/features/issue-panel/__tests__/IssuePanel.test.tsx -->

## How we built it: backend

The control plane is a Node 22 service (Fastify) with PostgreSQL. Tenant data is separated by row-level security, every change goes through a command pipeline that checks permissions and separation of duties and writes an audit record, and work runs on durable jobs. The compiler, procedure language and runtime are pure code with no input or output, so they are tested without a database. Audit records are append-only application records.

<!-- claim: tenant separation -> apps/control-plane/test/integration/s03-cross-tenant.test.ts, integration-tenant-isolation.test.ts -->
<!-- claim: permissions, SoD and audit through the pipeline -> apps/control-plane/test/integration/iam-inv-04-controlled-authz.test.ts, audit-coverage.test.ts -->
<!-- claim: pure packages -> `pnpm deps:check` rules R-DEP-03a to 03d in .dependency-cruiser.cjs; tools/dev/test/deps-rules.test.ts "R-DEP-03a-pure-no-core" -->

The service checks its own registrations when it starts. If a command or query does not say how its permission is checked, the service does not start.

<!-- claim: startup check -> apps/control-plane/src/composition/iam.test.ts "refuses to start with every violation listed"; apps/control-plane/src/modules/iam/domain/registration-conformance.test.ts "needs a resource resolver when the permission never applies to the tenant" -->

## Integrations

Jira (global page, issue panel, linked records read for context) and Confluence (page import) are used in the demo. The decision trace is labeled "LIVE · Jira direct" because context is read from Jira directly.

<!-- claim: Jira and Confluence use -> beats 1, 2, 4; demo-story.test.ts; live run [VERIFY: live site evidence, gate record] -->
<!-- claim: label -> apps/web/src/features/executions/DecisionTracePanel.tsx, contextLabel.ts; beat 4 -->

## Design

Each screen leads with the decision and its reason. A refusal says what is missing, in a sentence, with a reference for the audit trail. A restricted qualification is shown with its restrictions and expiry and is never styled as a plain approval.

<!-- claim -> beats 5 and 6; apps/web/src/features/qualification/__tests__ ; packages/ui-kit/src/selectors/dispositionTone.test.ts -->

The menu offers each person the screens their roles allow. The requester sees Sources, Procedures and the run list; the administrator sees Roles and no run work. The audit reference on a refusal can be copied with the keyboard as well as the mouse.

<!-- claim: menu per role -> apps/web/src/app/nav/__tests__/navModel.test.ts "gives U1 Sources and Procedures (beats 2, 3, 7) and the run list (beats 4, 6)", "gives the administrator Roles and Settings, and no run work" -->
<!-- claim: audit reference copy -> packages/ui-kit/src/components/CorrelationIdChip/CorrelationIdChip.test.tsx "copies with the keyboard and confirms in the live region" -->

## Evaluation

No practitioner has validated ProcedureOS yet. The checks we ran are automated tests on synthetic fixtures; they show the code does what we describe, not that it helps a real team. `[S20 register entry replaces this when one exists]`

<!-- claim: validation gap -> docs/DEMO-SCRIPT.md (end card) -->

## Challenges

Forge platform behavior around remote backends and event timing, and enforcing separation of duties with a small team, both shaped the build. Confluence changes arrive after a delay, so the app picks up an edited page when someone presses "Check for changes" and imports it.

<!-- claim: Confluence delay -> DEMO-FIXTURES Part C beat 7 [VERIFY: SPK-03] -->

Two problems passed the unit tests and showed up when we installed the app on a site. The Atlassian icon packages are CommonJS modules, and in the production bundle a default import arrived as a module object, so the global page rendered blank. We now unwrap those imports, and a headless browser check (`pnpm ui:smoke`) renders each UI entry and the menu of each demo persona. Separately, the service refused to start against a real database because five source queries named no resource for their permission check. The startup check stopped it before any request was served, and a test now covers it.

<!-- claim: icon bundle -> packages/ui-kit/src/tokens/cjsDefault.test.ts "unwraps the module object a Node-semantics default import yields", "holds renderable components, never module objects"; apps/web/scripts/ui-smoke.ts -->
<!-- claim: startup check found the source reads -> apps/control-plane/src/composition/iam.test.ts "passes the source reads, which name the catalog as their resource" -->

## Limitations and roadmap

- Scope of this release: one demo story. Not built: holding or migrating a run already in flight when the SOP changes, Teamwork Graph discovery, the dossier export, sandbox comparisons and a visual designer.
- We have not connected an external MCP client.
- All data is synthetic. There is no customer data and no production outcome is claimed.
- The qualification is an internal record. It is not a compliance result and it does not change an ERP.
- The app has no write scopes, so to follow the story on your own Jira and Confluence you create the issues and the page by hand. The sample workspace needs none of that.
- No comparison with other products has been done.

<!-- claim: scope list -> docs/INSTALL-JUDGES.md section 15 -->
<!-- claim: no write scopes -> apps/forge/manifest.yml -->

## Try it

[Install ProcedureOS](https://developer.atlassian.com/console/install/d586381c-4c00-4d11-95fd-c7f93620c97e?signature=AYABeK3nQ29NkkuKXnNM3v%2BIyHgAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBLhfJG%2Fp5shs5W7UX%2BOOlIAAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDFuD9rgjxnjrc%2BNXIAIBEIA7L4pHAMpSuUj6TNNoUK7QYkdygBGaBCUmwbonqX%2BHPzC5%2BZfubKEa%2FJDRZa%2BgwgqpdXRJqkkxpgcQdsgAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgH%2FjC%2B5ya6AHfUlElJfkoQNAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMx7ayU%2FEHxJ7C5p%2BjAgEQgDue1E5bgvI7brAlTqwS3azsA3lJG005FJo9Ys2EKfhEy9lPBwvKpDKgCHPSs%2FYiXfWghDFTVaEVOEM9LgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAZNHHjGRTBgz8Oz2IhItoGUAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAzQehxkvS09Yj%2FDGmoCARCAO7R9%2FDjogiu7Sv0mQhaudrIJgjrFWQN88%2BFunva5pg1wTMnX1CdYCSxG084ipevzzaEj81jKm9EhzQpdAgAAAAAMAAAQAAAAAAAAAAAAAAAAAPt4NASPvvNZUxYPrIYbja3%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADL3CNkFYYzA0x9IllWDKHuuAhFRmDK1k7RgYzWSB0bW2RnNzPCoTH1IilEmgCR5Ns68EA9saPwYUg8O3xIwUXyc1vE%3D&product=jira&product=confluence) on a Jira and Confluence site you administer ([privacy policy](https://procedureos.duckdns.org/privacy)). Steps and expected screens: [INSTALL-JUDGES.md](../../../INSTALL-JUDGES.md). With one account, open ProcedureOS and choose "Try it with sample data". To follow the story on your own data you need a Jira and Confluence site you administer and three user accounts. The guide gives timings once a non-developer has run it. `[VERIFY: Gate I]`

<!-- claim: setup steps -> docs/INSTALL-JUDGES.md; docs/DEMO-FIXTURES.md -->

## Category and bonuses

Category: Apps for Specialized Industries `[VERIFY: official rules]`. Bonus: Best Rovo Agent, for the ProcedureOS guide.

<!-- claim: agent bonus -> apps/forge/manifest.yml (module rovo:agent); apps/control-plane/test/integration/agent-gateway.test.ts "is refused every controlled command by the command bus, whoever it acts for"; live session recorded in docs/ADR/spikes/SPK-05-rovo-mcp.md -->

<!-- DEVPOST TEXT ENDS -->

## Notes for the audit (not part of the submission)

- Word count of the text above must be 900–1,400 for the final version (S23 T23-024). The text is about 1,400 words of prose (headings, links and markers not counted), so removing the `[VERIFY]` sentences that lack evidence keeps it above 900. Add text only with an evidence comment, then run `pnpm release:claims-audit`.
- The tagline is under 200 characters.
- Claims that depend on live evidence (the install link, a live round trip, QR-105 routing, beat 7) are marked `[VERIFY]` above and must be removed if the evidence is not there at submission.
- Do not add: first, only, unique, guarantees, compliant, certified, customers, real-time, instantly or Teamwork Graph, unless a passing test or a recorded live run supports them. Rovo claims rest on the agent gateway tests and the live session in SPK-05; say nothing about an MCP client until one has been connected.
