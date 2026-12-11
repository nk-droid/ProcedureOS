---
title: ProcedureOS Glossary
owner: S01
updated: 2026-12-10
---

# Glossary

Canonical vocabulary for ProcedureOS. Use these terms and identifiers in code, specs, UI copy and docs. Each entry names the spec that owns the concept and the SRS section that defines it.

To add or change a term, open a pull request that edits this file; `pnpm glossary:lint` checks the format. If this glossary and the S00 program architecture disagree, the S00 wording wins and this file is corrected.

## A

### Access context

- **Definition:** The principal context under which a context fact was retrieved: `INVOKING_USER`, `APP_SERVICE_PRINCIPAL` (admin-approved background refresh scopes only) or `SANDBOX_USER`. Snapshots resolved as the app principal never authorize a controlled action, and every display or export re-checks the viewer.
- **Canonical identifier:** `AccessContext`
- **Owner:** S05
- **SRS:** §7.20
- **Not to be confused with:** Principal

### ADR

- **Definition:** Architecture decision record in `docs/ADR/` with front matter (status, owner, deciders, ratify-by date, decisions, spikes) and a status of Proposed, Accepted, Amended, Superseded, Rejected or Deprecated. An ADR becomes Accepted only after the spikes it cites have started, and a contradicted spike outcome needs an addendum.
- **Canonical identifier:** `ADR-nnn` / `AdrFrontMatter`
- **Owner:** S01
- **SRS:** §22.1

### Agent draft

- **Definition:** A non-authoritative proposal, such as a deviation, evidence request or procedure draft, prepared by a Rovo or MCP tool for a user and bound to the revisions it read. Only that user can submit it, through the UI, and submission revalidates the bindings (`DRAFT_STALE`).
- **Canonical identifier:** `agent_drafts` / `agd_`
- **Owner:** S16
- **SRS:** §13.5
- **Not to be confused with:** Procedure draft

### Agent gateway

- **Definition:** The control-plane module that maps every Rovo action and MCP tool to the same command and query handlers the UI uses, classifies tools by agent tool class and logs each call as an agent invocation.
- **Canonical identifier:** `agent-gateway`
- **Owner:** S16
- **SRS:** §13.5
- **Not to be confused with:** Atlassian gateway

### Agent invocation

- **Definition:** Append-only record of one Rovo or MCP tool call with tool key, catalog version, acting user, outcome and correlation ID; it holds IDs, hashes and enums only.
- **Canonical identifier:** `agent_invocations` / `agi_`
- **Owner:** S16
- **SRS:** §13.6

### Agent on behalf of user

- **Definition:** Principal type for Rovo actions and MCP tools: the agent acts for the end user, every check is evaluated as that user, and only `READ`, `DRAFT` and `NOTIFY` tools are available.
- **Canonical identifier:** `AGENT_ON_BEHALF_OF_USER`
- **Owner:** S03
- **SRS:** §13.5
- **Not to be confused with:** App principal, System job principal

### Agent tool class

- **Definition:** Class of every agent tool: `READ`, `DRAFT`, `NOTIFY` or `CONTROLLED`. `CONTROLLED` tools are never exposed to agents in R1 or R2.
- **Canonical identifier:** `AgentToolClass`
- **Owner:** S16
- **SRS:** §7.17
- **Not to be confused with:** Controlled command

### AI provider

- **Definition:** The `AiProvider` port through which extraction, explanations and proposals call a model (default adapter: Anthropic Messages API). It is used only with tenant opt-in, its output is never authoritative, and every workflow also works with AI disabled.
- **Canonical identifier:** `AiProvider` / `AI_UNAVAILABLE`
- **Owner:** S07
- **SRS:** §7.7
- **Not to be confused with:** Decision evaluation

### Analytics projection

- **Definition:** Rebuildable read model derived from domain events, such as trace projections and analytics snapshots, that reports metrics with their instrumentation boundary, cohort and data origin; projections never feed back into decisions.
- **Canonical identifier:** `trace_projections` / `analytics_snapshots` / `prj_`
- **Owner:** S18
- **SRS:** §7.16
- **Not to be confused with:** Audit event

### Analytics report request

- **Definition:** R2 asynchronous request for an analytics report, evaluated against viewer permissions and minimum cohort size.
- **Canonical identifier:** `analytics_report_requests` / `arq_`
- **Owner:** S18
- **SRS:** §7.16

### App principal

- **Definition:** Principal type for lifecycle events, product triggers and scheduled jobs. It may perform only operations the principal policy marks as app-permitted, never controlled commands, and app credentials never widen what a user can see.
- **Canonical identifier:** `APP` / `AppPrincipalReason`
- **Owner:** S03
- **SRS:** §13.7
- **Not to be confused with:** System job principal, Agent on behalf of user

### App principal reason

- **Definition:** Required reason carried by every `APP` principal: `LIFECYCLE`, `PRODUCT_TRIGGER`, `SCHEDULED_RECONCILIATION`, `BACKGROUND_CONTEXT_REFRESH`, `CONFIGURED_AUTOMATION` or `SOURCE_CHANGE_PROCESSING`.
- **Canonical identifier:** `AppPrincipalReason`
- **Owner:** S03
- **SRS:** §13.7

### Approval outcome

- **Definition:** Decision recorded on an approval node: `APPROVE`, `REJECT` or `REQUEST_CHANGES`; every outcome needs a declared path in the procedure graph.
- **Canonical identifier:** `ApprovalOutcome`
- **Owner:** S11
- **SRS:** §7.12
- **Not to be confused with:** Procedure review

### Approval record

- **Definition:** Immutable record of one human decision on an approval step: actor, time, outcome, comments, policy result and the decision and obligation revisions it satisfies. After a material input change it stays historical; reuse needs an explicit compatibility policy.
- **Canonical identifier:** `approval_records` / `apr_`
- **Owner:** S11
- **SRS:** §7.12
- **Not to be confused with:** Procedure approval

### Artifact signer

- **Definition:** Kernel port that signs the content hash of a compiled release artifact at publication (HMAC in R1, KMS-backed later), so tampering with a published version is detectable.
- **Canonical identifier:** `ArtifactSigner`
- **Owner:** S02
- **SRS:** §8.6
- **Not to be confused with:** Content hash

### Assignment

- **Definition:** The binding of a human step execution to an eligible user from the step's role-mapping pool, with due date and reminders. An assignment never grants permission to complete or approve by itself.
- **Canonical identifier:** `assignments` / `asg_`
- **Owner:** S11
- **SRS:** §7.12
- **Not to be confused with:** Role member

### Atlassian gateway

- **Definition:** The only path to Jira, Confluence, JSM and Teamwork Graph APIs, with two transports (Forge `asUser`/`asApp` calls and Forge Remote tokens) under one principal policy, backoff and error mapping.
- **Canonical identifier:** `packages/atlassian-gateway`
- **Owner:** S15
- **SRS:** §13.7
- **Not to be confused with:** Agent gateway

### Audit archive

- **Definition:** R2 manifest of a monthly audit partition streamed to encrypted object storage, with sequence range, file hash and chained manifest hash; R3 adds audit export checkpoints for external archive sinks.
- **Canonical identifier:** `audit_archives` / `aar_` / `audit_export_checkpoints`
- **Owner:** S02
- **SRS:** §11.3

### Audit class

- **Definition:** Per-command audit setting: `FULL` (default), `REJECTIONS_ONLY` for non-material commands such as heartbeats, or `TELEMETRY` (rejections plus aggregated counters). Rejections are always recorded.
- **Canonical identifier:** `auditClass`
- **Owner:** S02
- **SRS:** §7.14

### Audit event

- **Definition:** Append-only record of a material command, state transition, rejection or system action, with principal, before and after state references, correlation ID and result. It never stores restricted payloads, and application roles cannot update or delete it.
- **Canonical identifier:** `audit_events` / `aud_` / `AuditWriter`
- **Owner:** S02
- **SRS:** §7.14
- **Not to be confused with:** Domain event, Authoring event

### Audit seal

- **Definition:** R2 hourly per-tenant hash chain over audit event hashes in sequence order. It detects late or altered rows; it does not prevent them.
- **Canonical identifier:** `audit_seals`
- **Owner:** S02
- **SRS:** §7.14

### Authoring event

- **Definition:** Append-only telemetry of meaningful authoring and review actions (start and end, material correction, validation failure, publication) with a pseudonymous actor, used to measure authoring effort; it never contains document bodies.
- **Canonical identifier:** `authoring_events` / `ate_`
- **Owner:** S20
- **SRS:** §7.23
- **Not to be confused with:** Audit event

### Authoritative negative fact

- **Definition:** A negative or clear value, such as no applicable open finding, which is allowed only when every source of the field reports `COMPLETE_WITHIN_DECLARED_SCOPE`, is fresh, the scope mapping is resolved and no unreviewed candidate remains. Otherwise the value stays unknown; an empty Teamwork Graph result never counts.
- **Canonical identifier:** —
- **Owner:** S05
- **SRS:** §7.20
- **Not to be confused with:** Fact state, Teamwork Graph discovery

### Authorization decision

- **Definition:** Result of `AuthorizationService.authorize`: allowed, or denied with `FORBIDDEN`, `SOD_VIOLATION` or `DELEGATION_INVALID`, plus the policy version, evaluated principal, delegation used and reason codes. A denial never throws, and controlled commands record the decision in their audit event.
- **Canonical identifier:** `AuthzDecision` / `AuthorizationService`
- **Owner:** S03
- **SRS:** §7.2
- **Not to be confused with:** Decision evaluation

### Authorization policy version

- **Definition:** Immutable, hashed snapshot of a tenant's roles, members, role mappings, SoD rules and delegations, created on every policy change. Controlled audit events cite the version that authorized them.
- **Canonical identifier:** `authorization_policy_versions` / `apv_`
- **Owner:** S03
- **SRS:** §7.2

## B

### Block reason code

- **Definition:** Typed reason a step or execution is `BLOCKED`, such as `CONTEXT_INCOMPLETE`, `EVIDENCE_NOT_ACCEPTED`, `HOLD_ACTIVE` or `MIGRATION_PENDING`, shown with a safe explanation, a responsible role and a permitted next action.
- **Canonical identifier:** `BlockReasonCode`
- **Owner:** S10
- **SRS:** §7.11
- **Not to be confused with:** Error code

## C

### CAPA link

- **Definition:** Link from a deviation or quality finding to a corrective and preventive action record, typically a Jira issue, with its own status. Closing the linked issue does not establish effectiveness.
- **Canonical identifier:** `capa_links` / `cap_`
- **Owner:** S12
- **SRS:** §7.14
- **Not to be confused with:** Corrective action effectiveness

### Causation ID

- **Definition:** Reference on a command, event, job or audit row to the command or event that directly triggered it; with the correlation ID it reconstructs cause and effect.
- **Canonical identifier:** `causationId`
- **Owner:** S02
- **SRS:** §16.4
- **Not to be confused with:** Correlation ID

### Change class

- **Definition:** Materiality class an authorized owner records on a change review: `EDITORIAL`, `CLARIFICATION_REQUIRING_REVIEW`, `MATERIAL_OBLIGATION_CHANGE` or `URGENT_CONTROL_CHANGE`; an AI diff is advisory only.
- **Canonical identifier:** `ChangeClass`
- **Owner:** S14
- **SRS:** §10.4
- **Not to be confused with:** Diff class

### Change disposition

- **Definition:** Immutable decision on how one affected in-progress execution responds to a change: `CONTINUE_ON_PINNED_VERSION`, `PAUSE_PENDING_REVIEW`, `MIGRATE`, `CANCEL` or `START_CORRECTIVE_OR_REQUALIFICATION`, with rationale, actor and effective interval. Continuation never overrides a non-waivable hold.
- **Canonical identifier:** `change_dispositions` / `cdp_` / `ChangeDispositionKind`
- **Owner:** S14
- **SRS:** §10.4
- **Not to be confused with:** Qualification disposition

### Change impact

- **Definition:** One assessed target of a change review (new executions, an execution in progress, a completed execution or a current qualification) with its impact outcome and required disposition.
- **Canonical identifier:** `change_impacts` / `imp_`
- **Owner:** S14
- **SRS:** §10.4

### Change response policy

- **Definition:** Versioned, preapproved policy declared in the procedure that decides whether unassessed or material source drift places affected controlled actions on hold.
- **Canonical identifier:** `changeResponsePolicy`
- **Owner:** S14
- **SRS:** §10.4

### Change review

- **Definition:** Record created when source drift is detected, with prior and new source versions, detection and effective times, proposed differences, owner, classification and treatment of existing work. Unassessed changes stay visibly unassessed.
- **Canonical identifier:** `source_change_reviews` / `chg_`
- **Owner:** S14
- **SRS:** §10.4
- **Not to be confused with:** Procedure review

### Change review status

- **Definition:** Lifecycle of a change review: `UNASSESSED`, `IN_TRIAGE`, `CLASSIFIED`, `DRAFT_IN_PROGRESS`, `PUBLISHED`, `CLOSED_NO_ACTION` or `CLOSED`.
- **Canonical identifier:** `ChangeReviewStatus`
- **Owner:** S14
- **SRS:** §10.4

### Checkpoint kind

- **Definition:** The controlled boundary at which context is re-resolved and checked: `RUN_START`, `CONTROLLED_APPROVAL`, `QUALIFICATION_DECISION` or `EXTERNAL_APPLICATION`.
- **Canonical identifier:** `CheckpointKind`
- **Owner:** S05
- **SRS:** §9.7
- **Not to be confused with:** Snapshot purpose

### Claim

- **Definition:** A product or outcome statement in the claim register with evidence category, metric definition and status; only claims backed by real observed evidence may be presented as results.
- **Canonical identifier:** `claim_evidence` / `clm_`
- **Owner:** S20
- **SRS:** §27
- **Not to be confused with:** Honesty label

### Claim evidence category

- **Definition:** Kind of evidence behind a claim: `PRACTITIONER_OBSERVATION`, `ACTUAL_USER_TASK`, `REPRESENTATIVE_INTERNAL_SESSION`, `SYNTHETIC_ACCEPTANCE_FIXTURE`, `ENGINEERING_BENCHMARK` or `DOCUMENTED_COMPARATOR_CAPABILITY`. Synthetic fixtures never count as customer evidence.
- **Canonical identifier:** `ClaimEvidenceCategory`
- **Owner:** S20
- **SRS:** §27.2

### Claim status

- **Definition:** Status of a claim: `HYPOTHESIS`, `OBSERVED`, `INCONCLUSIVE` or `CONTRADICTED`; contradicted results are retained, not deleted.
- **Canonical identifier:** `ClaimStatus`
- **Owner:** S20
- **SRS:** §27

### Clause review status

- **Definition:** Coverage-ledger status of a source clause: `UNREVIEWED`, `MAPPED_RULE`, `MAPPED_OBLIGATION`, `MAPPED_INSTRUCTION`, `UNRESOLVED` or `OUT_OF_SCOPE`. Unresolved material clauses block publication, and only humans may set a `MAPPED_*` status or `OUT_OF_SCOPE`.
- **Canonical identifier:** `ClauseReviewStatus`
- **Owner:** S04
- **SRS:** §7.4
- **Not to be confused with:** Coverage state

### Command envelope

- **Definition:** Canonical wrapper of every mutating command: command name, `schemaVersion`, client command ID, required idempotency key, expected aggregate revisions and a Zod-validated payload.
- **Canonical identifier:** `CommandEnvelope`
- **Owner:** S02
- **SRS:** §12.1
- **Not to be confused with:** Event envelope

### Command pipeline

- **Definition:** The kernel sequence every command passes: schema validation, authorization, idempotency, load with expected revision, domain handler, and one transaction that writes state, audit and outbox together.
- **Canonical identifier:** `CommandBus`
- **Owner:** S02
- **SRS:** §9.2

### Comparator evaluation

- **Definition:** Documented assessment of a comparator product's capability, used to substantiate differentiation statements.
- **Canonical identifier:** `comparator_evaluations` / `cev_`
- **Owner:** S20
- **SRS:** §27.2

### Compensation

- **Definition:** A separately defined, authorized and idempotent business action that counteracts a completed external effect where possible. It is not a database rollback and may not fully reverse the original effect.
- **Canonical identifier:** `compensation`
- **Owner:** S10
- **SRS:** §9.5

### Compilation result

- **Definition:** Immutable output of compiling a draft: diagnostics, canonical IR, compiler and schema versions, and content hash. Publication turns a passing result into an immutable, signed release artifact.
- **Canonical identifier:** `compilation_results` / `cmp_`
- **Owner:** S06
- **SRS:** §8.6
- **Not to be confused with:** Procedure version

### Completion rule

- **Definition:** The PDL `completion` section that defines when an execution may end successfully, evaluated only against applicable obligations. An execution cannot complete while applicable required nodes remain incomplete, blocked or unresolved.
- **Canonical identifier:** `completion`
- **Owner:** S06
- **SRS:** §8.2
- **Not to be confused with:** Execution completion

### Configuration profile

- **Definition:** R3 named set of tenant setting overrides and connection selections for sandbox, test or production use.
- **Canonical identifier:** `configuration_profiles` / `cfp_`
- **Owner:** S03
- **SRS:** §7.1

### Content hash

- **Definition:** SHA-256 over the RFC 8785 canonical JSON of an artifact, written `sha256:<64 hex>`. It proves content identity only, not document authenticity or that an inspection physically happened.
- **Canonical identifier:** `Sha256`
- **Owner:** S02
- **SRS:** §8.6
- **Not to be confused with:** Evidence verification method

### Context contract

- **Definition:** Versioned, immutable declaration pinned in a published procedure: subject scope, required and optional facts, approved sources and adapters, freshness limits, evaluation checkpoints and the behavior for unknown or conflicting results.
- **Canonical identifier:** `context_contracts` / `cct_` / `ContextContractV1`
- **Owner:** S05
- **SRS:** §7.20
- **Not to be confused with:** Evidence contract

### Context coverage

- **Definition:** Per-source statement, recorded in each context snapshot, of how completely a source was queried within the declared scope for the authorized principal. Completeness names the source and scope and never implies knowledge of every organizational record.
- **Canonical identifier:** `context_snapshot_sources` / `CoverageState`
- **Owner:** S05
- **SRS:** §7.20
- **Not to be confused with:** Coverage ledger

### Context edge

- **Definition:** An attributed relationship between two context objects, for example finding to supplier site, with provenance and mapping method.
- **Canonical identifier:** `context_edges` / `ced_`
- **Owner:** S05
- **SRS:** §7.3

### Context fact

- **Definition:** One immutable, attributed field value in a context snapshot with its state, provenance class, query method, verification status and source references. Unknown, stale or conflicting values are stored as null with a typed reason.
- **Canonical identifier:** `context_facts` / `cfa_`
- **Owner:** S05
- **SRS:** §7.20
- **Not to be confused with:** Evidence record

### Context object

- **Definition:** A normalized external object such as a supplier, site, part revision or quality finding, referenced by stable source identifiers.
- **Canonical identifier:** `context_objects` / `cob_`
- **Owner:** S05
- **SRS:** §7.3

### Context refresh job

- **Definition:** Tracked job that re-resolves context for an execution or scope after a trigger, with expected revision, attempts and result.
- **Canonical identifier:** `context_refresh_jobs` / `crj_`
- **Owner:** S05
- **SRS:** §11.1.1

### Context snapshot

- **Definition:** Immutable, hashed result of resolving a context contract for a scope at a point in time, with per-source coverage, facts, source and query versions, checked times, access context and freshness expiry.
- **Canonical identifier:** `context_snapshots` / `css_` / `ContextSnapshot`
- **Owner:** S05
- **SRS:** §11.1.1
- **Not to be confused with:** Source snapshot

### Context source binding

- **Definition:** R2 tenant binding of a context contract source to concrete Atlassian containers, such as the Jira projects that hold the quality register.
- **Canonical identifier:** `context_source_bindings`
- **Owner:** S05
- **SRS:** §7.20

### Control plane

- **Definition:** The remote ProcedureOS service (`api` and `worker` roles on PostgreSQL 16) that owns domain authority: compilation, authorization, durable execution, evidence, qualification, change control and audit.
- **Canonical identifier:** `apps/control-plane`
- **Owner:** S02
- **SRS:** §13.7
- **Not to be confused with:** Forge app

### Controlled action kind

- **Definition:** Kind of controlled action an operational hold can block: `STEP_COMPLETION`, `APPROVAL_DECISION`, `QUALIFICATION_DECISION`, `EXTERNAL_APPLICATION`, `EXECUTION_START` or `ALL_CONTROLLED`.
- **Canonical identifier:** `ControlledActionKind`
- **Owner:** S14
- **SRS:** §9.2

### Controlled command

- **Definition:** A command with governance effect, such as approve, publish, waive, migrate, qualify or release a hold. It needs an authorized `USER` principal, SoD checks and current revisions, and it records the authorization policy version; agents and app principals can never run one.
- **Canonical identifier:** `controlled: true`
- **Owner:** S03
- **SRS:** §9.2
- **Not to be confused with:** Agent tool class

### Corrective action effectiveness

- **Definition:** Immutable review result recording whether a corrective action was verified effective, with method, reviewer and evidence; distinct from the action being implemented or its Jira issue being closed.
- **Canonical identifier:** `corrective_action_effectiveness` / `cae_`
- **Owner:** S13
- **SRS:** §7.21
- **Not to be confused with:** CAPA link

### Correlation ID

- **Definition:** Identifier created at first ingress and propagated through events, jobs, adapter calls, audit rows and logs (header `x-pos-correlation-id`) so one interaction can be traced end to end.
- **Canonical identifier:** `cor_` / `CorrelationId`
- **Owner:** S02
- **SRS:** §7.14
- **Not to be confused with:** Idempotency key, Causation ID

### Coverage ledger

- **Definition:** Per-clause review record for a source snapshot showing whether each clause was mapped to a rule, obligation or instruction, left unresolved or ruled out of scope, with reviewer and rationale. It records the human review of business completeness that static validation cannot prove.
- **Canonical identifier:** `source_clause_reviews` / `clr_`
- **Owner:** S04
- **SRS:** §7.4
- **Not to be confused with:** Context coverage

### Coverage state

- **Definition:** Per-source coverage value: `COMPLETE_WITHIN_DECLARED_SCOPE`, `PARTIAL`, `UNAVAILABLE`, `ACCESS_LIMITED`, `UNSUPPORTED` or `UNKNOWN`. Discovery adapters never report complete coverage.
- **Canonical identifier:** `CoverageState`
- **Owner:** S05
- **SRS:** §7.20
- **Not to be confused with:** Clause review status

## D

### Data classification

- **Definition:** Sensitivity class of every table, column, object category and log field: `PUBLIC`, `INTERNAL`, `CONFIDENTIAL` or `RESTRICTED`, with handling rules for logging, AI, export and storage in `docs/security/DATA-CLASSIFICATION.md`.
- **Canonical identifier:** `docs/security/data-catalog.yaml` / `DataClass`
- **Owner:** S22
- **SRS:** §11.2

### Data origin

- **Definition:** Origin label on every record that can feed analytics, dossiers or claims: `LIVE`, `SYNTHETIC`, `SANDBOX` or `RETROSPECTIVE`. Derived records inherit it, and non-`LIVE` data is excluded from production analytics and claims.
- **Canonical identifier:** `DataOrigin` / `data_origin`
- **Owner:** S02
- **SRS:** §7.16
- **Not to be confused with:** Honesty label, Query method

### DB role

- **Definition:** One of the PostgreSQL roles that separate duties: `pos_migrator` (DDL only), `pos_app` (request and job transactions), `pos_kernel` (cross-tenant kernel work), `pos_analytics_ro`, `pos_retention` (guarded purge), `pos_tenant_resolver` (tenant resolution before a tenant is bound) and `pos_qa_readonly` (dev and staging tests). No application role has BYPASSRLS.
- **Canonical identifier:** `pos_app` / `pos_kernel` / `pos_retention`
- **Owner:** S02
- **SRS:** §11.2

### Dead-letter item

- **Definition:** A job, event delivery or inbound event that exhausted its retries, parked with payload references, error fingerprint and attempt count for an operator to replay or discard.
- **Canonical identifier:** `dead_letter_items` / `dlq_`
- **Owner:** S02
- **SRS:** §16.4
- **Not to be confused with:** Integration job

### Decision authority mode

- **Definition:** Where a qualification decision is authoritative: `INTERNAL_RECORD` (ProcedureOS owns the record and labels it an internal decision) or `EXTERNAL_SYSTEM` (a configured adapter applies it and its application status is tracked separately).
- **Canonical identifier:** `DecisionAuthorityMode`
- **Owner:** S13
- **SRS:** §7.22
- **Not to be confused with:** Authorization decision, External application status

### Decision checkpoint

- **Definition:** A runtime boundary (run start, controlled approval, qualification decision, external application) at which context is re-resolved, holds are checked and the current decision and obligation revisions are written to an immutable checkpoint record.
- **Canonical identifier:** `execution_checkpoints` / `chk_`
- **Owner:** S10
- **SRS:** §9.7

### Decision evaluation

- **Definition:** Immutable record of one deterministic rule evaluation: procedure and rule versions, context snapshot, typed inputs and their states, evaluation time, principal, matched rules, outcome and activated obligations.
- **Canonical identifier:** `decision_evaluations` / `dec_`
- **Owner:** S10
- **SRS:** §7.20
- **Not to be confused with:** Authorization decision, Decision replay

### Decision explanation

- **Definition:** Permission-filtered chain of fact, approved rule and required action for a decision. A viewer without source access gets a safe, action-oriented explanation without restricted titles, excerpts or existence disclosure.
- **Canonical identifier:** `getDecisionExplanation` / `PermissionFilteredExplanation`
- **Owner:** S05
- **SRS:** §14.5.1

### Decision log

- **Definition:** Append-only log in `docs/ADR/decision-log.md` of ADR status changes, non-ADR engineering decisions (`DL-nnn`) and program decisions (`PRG-DEC-nn`).
- **Canonical identifier:** `DL-nnn` / `PRG-DEC-nn`
- **Owner:** S01
- **SRS:** §22.1
- **Not to be confused with:** ADR

### Decision replay

- **Definition:** Re-evaluation of a recorded decision from the immutable procedure artifact and retained snapshot without live side effects. Replay results are labeled historical and never authorize a current action.
- **Canonical identifier:** `decision_replays` / `rpl_`
- **Owner:** S09
- **SRS:** §7.20
- **Not to be confused with:** Sandbox comparison, Decision evaluation

### Decision revision

- **Definition:** Monotonic counters on an execution (`contextRevision`, `decisionRevision`, `obligationRevision`) that advance when material facts change. Controlled commands must quote the current values or are rejected with `DECISION_SUPERSEDED`.
- **Canonical identifier:** `contextRevision` / `decisionRevision` / `obligationRevision`
- **Owner:** S10
- **SRS:** §9.7
- **Not to be confused with:** Revision

### Decision route

- **Definition:** Route selected by the reference qualification policy: `STANDARD`, `ENHANCED`, `CONTEXT_REVIEW` or `HOLD`.
- **Canonical identifier:** `DecisionRoute`
- **Owner:** S19
- **SRS:** §8.5

### Decision rule

- **Definition:** A PDL rule with typed inputs, applicability scope, source-policy reference, true, false and unknown outcomes, and the stable obligation IDs it activates. Missing handling for a required unknown blocks publication.
- **Canonical identifier:** `decisionRules`
- **Owner:** S06
- **SRS:** §7.20

### Delegation

- **Definition:** Temporary, revocable grant of a permission from a delegator to a delegate with scope and validity interval. Its use is recorded on the authorization decision (R2 behavior; table exists in R1).
- **Canonical identifier:** `delegations` / `dlg_`
- **Owner:** S03
- **SRS:** §4.3
- **Not to be confused with:** Role mapping

### Demo namespace

- **Definition:** Label such as `demo:northstar` on seeded sample records so they stay identifiable, `SYNTHETIC` and removable without touching customer data; test runs use `qa:<runId>` namespaces in non-production environments only.
- **Canonical identifier:** `demo_namespaces` / `dns_` / `namespace`
- **Owner:** S19
- **SRS:** §7.1
- **Not to be confused with:** Tenant, Data origin

### Designer comment

- **Definition:** R3 review comment anchored to a node or clause in the procedure designer.
- **Canonical identifier:** `designer_comments` / `dcm_`
- **Owner:** S08
- **SRS:** §7.8

### Designer layout

- **Definition:** Persisted node positions, groups and edge routes for a draft graph; presentation data stored outside the canonical PDL.
- **Canonical identifier:** `designer_layouts` / `dly_`
- **Owner:** S08
- **SRS:** §7.8

### Deviation

- **Definition:** A case recording that an execution departed from its procedure or hit an exception, with classification, severity, containment, owner and resolution.
- **Canonical identifier:** `deviations` / `dev_`
- **Owner:** S12
- **SRS:** §6.5
- **Not to be confused with:** Waiver, Quality finding

### Deviation classification

- **Definition:** Kind of deviation: `NONCONFORMANCE`, `EXCEPTION`, `WAIVER_REQUEST`, `TECHNICAL_FAILURE` or `DATA_QUALITY_ISSUE`.
- **Canonical identifier:** `DeviationClassification`
- **Owner:** S12
- **SRS:** §6.5

### Deviation status

- **Definition:** Lifecycle of a deviation: `OPEN`, `IN_REVIEW`, `CONTAINED`, `RESOLVED`, `CLOSED` or `REJECTED`.
- **Canonical identifier:** `DeviationStatus`
- **Owner:** S12
- **SRS:** §7.14

### Diagnostic

- **Definition:** A compiler finding with a stable UPPER_SNAKE code (for example `OBLIGATION_UNSATISFIABLE`), severity, PDL path or node and clause reference. Any `ERROR` blocks publication.
- **Canonical identifier:** `Diagnostic`
- **Owner:** S06
- **SRS:** §7.6
- **Not to be confused with:** Error code

### Diagnostic severity

- **Definition:** Severity of a compiler diagnostic: `ERROR`, `WARNING`, `INFO` or `HINT`.
- **Canonical identifier:** `DiagnosticSeverity`
- **Owner:** S06
- **SRS:** §7.6

### Diff class

- **Definition:** Semantic-diff classification of one version-to-version change, such as `NODE_ADDED`, `CONDITION_CHANGED`, `OBLIGATION_CHANGED` or `DISPLAY_ONLY`; each entry carries a `material` flag.
- **Canonical identifier:** `DiffClass`
- **Owner:** S06
- **SRS:** §10.2
- **Not to be confused with:** Change class

### Discovery record

- **Definition:** Record of a customer-discovery conversation (current SOP location, systems of record, problem frequency, workaround); it contains participant data and is classified RESTRICTED.
- **Canonical identifier:** `discovery_records` / `dsc_`
- **Owner:** S20
- **SRS:** §27

### Domain event

- **Definition:** Typed, versioned business fact named in PascalCase past tense (for example `ObligationsEvaluated`) and published through the transactional outbox. Payloads carry IDs, revisions and hashes, never document bodies or restricted content.
- **Canonical identifier:** `DomainEvent`
- **Owner:** S02
- **SRS:** §16.4
- **Not to be confused with:** Audit event, Inbound event

### Dossier

- **Definition:** Human- and machine-readable export of a run's evidence, decisions, approvals and exceptions that separates controls satisfied in ProcedureOS, evidence accepted by declared methods, confirmed external effects and unresolved activity. Permissions are re-checked for every record.
- **Canonical identifier:** `dossier_exports` / `dsr_`
- **Owner:** S12
- **SRS:** §7.13
- **Not to be confused with:** Tenant export

### Draft edit session

- **Definition:** Short-lived record of a user editing a draft in the designer, used for presence and autosave coordination.
- **Canonical identifier:** `draft_edit_sessions` / `eds_`
- **Owner:** S08
- **SRS:** §7.8

### Draft origin

- **Definition:** How a compiled draft came into being, carried on `DraftCompiled`: `AI_EXTRACTION`, `TEMPLATE`, `MANUAL` or `AGENT`.
- **Canonical identifier:** `DraftCompiled.origin`
- **Owner:** S06
- **SRS:** §7.23

## E

### Effective time

- **Definition:** The instant from which a published version, change or restriction applies operationally (`effectiveFrom`, `effectiveUntil`; half-open interval). It is stored separately from source edit, detection and publication times.
- **Canonical identifier:** `effectiveFrom` / `effectiveUntil`
- **Owner:** S09
- **SRS:** §10.4

### Error code

- **Definition:** Top-level code in the response error envelope, such as `FORBIDDEN`, `CONFLICT_STALE_REVISION` or `HOLD_ACTIVE`, with HTTP status and retryability. Module-specific detail codes travel in `fieldErrors[].code` and need no catalog entry.
- **Canonical identifier:** `ErrorCode`
- **Owner:** S02
- **SRS:** §12.1
- **Not to be confused with:** Block reason code, Diagnostic

### Evaluation protocol

- **Definition:** Pre-registered plan for a validation evaluation with targets, tasks and measures; editable while `DRAFT` and immutable once `LOCKED`.
- **Canonical identifier:** `evaluation_protocols` / `evp_`
- **Owner:** S20
- **SRS:** §27

### Event envelope

- **Definition:** Common shape of every domain event: `eventId`, `eventType`, `schemaVersion`, `tenantId`, aggregate type, ID and revision, `occurredAt`, correlation and causation IDs, `dataOrigin` and `namespace`, with type-specific fields nested under `data`.
- **Canonical identifier:** `DomainEvent` / `obx_`
- **Owner:** S02
- **SRS:** §16.4
- **Not to be confused with:** Command envelope

### Evidence acceptance

- **Definition:** Review outcome of an evidence assessment: `PENDING`, `ACCEPTED`, `REJECTED` or `INVALIDATED`, recorded separately from the verification method.
- **Canonical identifier:** `EvidenceAcceptance`
- **Owner:** S12
- **SRS:** §7.22
- **Not to be confused with:** Evidence verification method

### Evidence assessment

- **Definition:** Immutable record of what an evidence version establishes against a contract version and scope: schema, applicability, freshness and integrity results, verification method, verifier, acceptance and reason.
- **Canonical identifier:** `evidence_assessments` / `eva_`
- **Owner:** S12
- **SRS:** §11.1.2
- **Not to be confused with:** Evidence record

### Evidence check result

- **Definition:** Result per assessment dimension (schema, applicability, freshness, integrity): `PASS`, `FAIL`, `NOT_EVALUATED` or `NOT_APPLICABLE`.
- **Canonical identifier:** `EvidenceCheckResult`
- **Owner:** S12
- **SRS:** §7.22

### Evidence contract

- **Definition:** Versioned declaration (`evidence:<key>@<semver>`) of the evidence an obligation requires: scope binding, typed fields, acceptable verification methods, reviewer authority and freshness and applicability checks.
- **Canonical identifier:** `evidence_contracts` / `evc_` / `EvidenceContractDefinitionV1`
- **Owner:** S12
- **SRS:** §7.13
- **Not to be confused with:** Context contract, Obligation

### Evidence gate

- **Definition:** Port defined by S10 and implemented by S12 that decides whether an obligation's evidence requirement is satisfied at a given time; the runtime uses no other evidence check before completion.
- **Canonical identifier:** `EvidenceGate` / `EvidenceGateResult`
- **Owner:** S12
- **SRS:** §7.13

### Evidence migration class

- **Definition:** Treatment of collected evidence when a run migrates: `REUSABLE`, `REQUIRES_ADDITIONAL_VERIFICATION`, `INVALID_FOR_TARGET` or `HISTORICAL_ONLY`.
- **Canonical identifier:** `EvidenceMigrationClass`
- **Owner:** S14
- **SRS:** §10.4

### Evidence object

- **Definition:** An uploaded evidence file in tenant-prefixed, SSE-KMS-encrypted object storage with hash, type and size metadata. Most evidence is referenced in Atlassian products rather than copied.
- **Canonical identifier:** `evidence_objects` / `eob_`
- **Owner:** S12
- **SRS:** §7.13
- **Not to be confused with:** Evidence record

### Evidence record

- **Definition:** Immutable, versioned metadata for one piece of submitted evidence (structured value, attestation, Jira or Confluence reference, or file) linked to its run, step, contract and obligation.
- **Canonical identifier:** `evidence_records` / `evd_`
- **Owner:** S12
- **SRS:** §7.13
- **Not to be confused with:** Evidence assessment, Evidence object

### Evidence upload session

- **Definition:** Short-lived session that issues a presigned upload URL and tracks checksum and scan results before an evidence object is accepted.
- **Canonical identifier:** `evidence_upload_sessions` / `eus_`
- **Owner:** S12
- **SRS:** §7.13

### Evidence verification method

- **Definition:** How evidence was verified: `SUBMITTED_UNVERIFIED`, `HUMAN_ATTESTED`, `SOURCE_CONFIRMED` or `NOT_VERIFIABLE_BY_CONFIGURED_METHOD`. UI labels show the actual method instead of a generic verified badge.
- **Canonical identifier:** `EvidenceVerificationMethod`
- **Owner:** S12
- **SRS:** §7.22
- **Not to be confused with:** Verification status, Content hash

### Execution completion

- **Definition:** An execution reaching `COMPLETED` or `COMPLETED_WITH_EXCEPTION`. It is a historical fact about one run: it never implies `QUALIFIED`, and later changes to the current qualification never rewrite it.
- **Canonical identifier:** `COMPLETED` / `ExecutionCompleted`
- **Owner:** S10
- **SRS:** §9.1.1
- **Not to be confused with:** Qualification disposition, Completion rule

### Execution issue link

- **Definition:** Link between an execution or step and a Jira issue, with sync status. A Jira issue being Done never completes a ProcedureOS step by itself.
- **Canonical identifier:** `execution_issue_links` / `ilk_`
- **Owner:** S15
- **SRS:** §13.2
- **Not to be confused with:** Step execution

### Execution run

- **Definition:** One execution of a published procedure version, pinned to that version at start, with its own state, requester, subject scope and history.
- **Canonical identifier:** `execution_runs` / `run_`
- **Owner:** S10
- **SRS:** §7.11
- **Not to be confused with:** Procedure test, Qualification record

### Execution state

- **Definition:** Run-level state: `DRAFT`, `READY`, `RUNNING`, `WAITING`, `BLOCKED`, `PAUSED`, `COMPLETED`, `COMPLETED_WITH_EXCEPTION`, `FAILED`, `CANCELLED` or `TERMINATED`.
- **Canonical identifier:** `ExecutionState`
- **Owner:** S10
- **SRS:** §9.1
- **Not to be confused with:** Step state, Qualification disposition

### Execution variable

- **Definition:** A typed runtime variable of an execution with a sensitivity class; `RESTRICTED` values are never logged or emitted in events.
- **Canonical identifier:** `execution_variables`
- **Owner:** S10
- **SRS:** §11.1

### Expression language

- **Definition:** The constrained PDL expression language (hand-written Pratt parser, typed evaluator, decimal semantics, execution limits) with access only to declared variables and node outputs. It has no file, network, reflection or dynamic code capability and gives a deterministic result for the same typed inputs.
- **Canonical identifier:** `packages/pdl`
- **Owner:** S06
- **SRS:** §8.4

### Extension registry

- **Definition:** Kernel-hosted `extension-sdk` surface through which industry packages register context profiles, fact derivers, applicability evaluators, dossier sections, action providers, jobs, consumers, publication checks and UI contributions. The modules that own each extension point define its semantics.
- **Canonical identifier:** `ExtensionRegistry` / `extension-sdk`
- **Owner:** S02
- **SRS:** §5.2
- **Not to be confused with:** Industry module

### External application status

- **Definition:** Evidence that a configured external system applied an intended decision: `NOT_APPLICABLE`, `PENDING`, `ACKNOWLEDGED`, `FAILED` or `UNKNOWN`. Confirmed not applied is `FAILED` with failure code `NOT_APPLIED_CONFIRMED`.
- **Canonical identifier:** `ExternalApplicationStatus` / `NOT_APPLIED_CONFIRMED`
- **Owner:** S13
- **SRS:** §9.1.1
- **Not to be confused with:** Qualification disposition, Integration job status

### External decision application

- **Definition:** Idempotent intent ledger entry for applying a qualification decision in an external system, with target identifiers, adapter version, idempotency key, status and acknowledgement or readback. Ambiguous timeouts stay `UNKNOWN` until reconciled.
- **Canonical identifier:** `external_decision_applications` / `xap_`
- **Owner:** S13
- **SRS:** §7.22
- **Not to be confused with:** Integration job

### Extraction item status

- **Definition:** Review status of an AI-extracted candidate: `PROPOSED`, `ACCEPTED`, `EDITED` or `REJECTED`.
- **Canonical identifier:** `ExtractionItemStatus`
- **Owner:** S07
- **SRS:** §7.7

### Extraction run

- **Definition:** One AI-assisted extraction of a candidate draft from an imported source snapshot, producing grounded extraction items and review items. It requires tenant AI opt-in and never publishes anything.
- **Canonical identifier:** `extraction_runs` / `exr_` / `extraction_items` / `exi_`
- **Owner:** S07
- **SRS:** §7.7
- **Not to be confused with:** Compilation result

## F

### Fact schema

- **Definition:** Versioned schema of the typed fields a context fact provides, such as `schema:scoped-quality-context@1.0.0`, referenced by context contracts and PDL.
- **Canonical identifier:** `fact_schemas` / `fsc_` / `FactSchemaV1`
- **Owner:** S05
- **SRS:** §7.20

### Fact state

- **Definition:** PDL-visible state of a fact: `known`, `unknown`, `stale` or `conflict` (lowercase, as in the SRS). An unknown, stale or conflicting required fact never becomes `false`, zero, low risk or no open issues.
- **Canonical identifier:** `FactState`
- **Owner:** S05
- **SRS:** §8.5
- **Not to be confused with:** Coverage state, Verification status

### Fail closed

- **Definition:** Design rule that missing authorization, unknown required context, stale revisions, active holds or unverifiable evidence block the controlled action with a typed, permission-safe reason instead of allowing it.
- **Canonical identifier:** —
- **Owner:** S00
- **SRS:** §3.3

### Feature flag

- **Definition:** Tenant or global switch with a `pos.*` key, stored in the kernel and cached with change notification; global rows are read-only to the application.
- **Canonical identifier:** `feature_flags` / `ffl_`
- **Owner:** S02
- **SRS:** §15.6

### Field cipher

- **Definition:** R2 kernel port (`FieldCipher` with `KeyService`) for field-level encryption of `RESTRICTED` values with KMS-managed keys; S22 holds key custody.
- **Canonical identifier:** `FieldCipher` / `KeyService`
- **Owner:** S02
- **SRS:** §15.3
- **Not to be confused with:** Data classification

### Finding applicability

- **Definition:** Recorded evaluation of whether a quality finding applies to a qualification scope (`APPLICABLE`, `NOT_APPLICABLE` or `UNRESOLVED`) with the relationships that justify it; a matching supplier name never establishes applicability.
- **Canonical identifier:** `FindingApplicability` / `finding_applicability_evaluations` / `fae_`
- **Owner:** S13
- **SRS:** §7.21

### Finding domain state

- **Definition:** Separate status dimensions of a quality finding: disposition, containment, corrective action and effectiveness. Closing a Jira issue or implementing an action never implies effective remediation.
- **Canonical identifier:** `FindingDomainState`
- **Owner:** S13
- **SRS:** §7.21

### Finding field mapping

- **Definition:** Versioned, reviewed mapping from Jira fields and statuses to finding domain states.
- **Canonical identifier:** `finding_field_mappings` / `ffm_`
- **Owner:** S13
- **SRS:** §7.21

### FIT (Forge Invocation Token)

- **Definition:** Signed JWT that Forge attaches to every call from Forge to the control plane. The control plane verifies signature (Forge JWKS), algorithm, issuer, audience, expiry and environment, and derives tenant and principal only from its claims.
- **Canonical identifier:** `FitVerifier` / `FitDerivedContext`
- **Owner:** S02
- **SRS:** §13.7
- **Not to be confused with:** Forge Remote token

### Fixture manifest

- **Definition:** Immutable, hashed manifest of a seeded fixture set (F-NORMAL, F-ADVERSE, F-UNKNOWN, F-OUT-OF-SCOPE and the run fixtures) and its expected assertions.
- **Canonical identifier:** `fixture_manifests` / `fxm_` / `FixtureManifest`
- **Owner:** S19
- **SRS:** §21.2

### Forge app

- **Definition:** The Atlassian Forge application (manifest, Custom UI bundles and thin functions) that owns modules, UI surfaces, product events, Rovo, MCP and the installation lifecycle, but makes no domain decisions.
- **Canonical identifier:** `apps/forge`
- **Owner:** S15
- **SRS:** §13.1
- **Not to be confused with:** Control plane

### Forge environment

- **Definition:** Forge `development`, `staging` or `production` environment, each bound to exactly one control-plane deployment; a FIT issued for another environment is rejected.
- **Canonical identifier:** `environment`
- **Owner:** S01
- **SRS:** §13.7
- **Not to be confused with:** Tenant

### Forge Remote token

- **Definition:** User or system token that Forge can supply to the control plane for calling Atlassian APIs. It lives only in a request-scoped vault inside the gateway and is never logged, persisted or returned.
- **Canonical identifier:** `TokenVault`
- **Owner:** S15
- **SRS:** §13.7
- **Not to be confused with:** FIT (Forge Invocation Token)

### Form definition

- **Definition:** Immutable, versioned typed form for a human step with fields, validation, visibility rules and per-field sensitivity; `RESTRICTED` fields are envelope-encrypted when submitted.
- **Canonical identifier:** `forms` / `frm_` / `FormDefinition`
- **Owner:** S11
- **SRS:** §7.12

### Freshness limit

- **Definition:** Maximum age a context contract allows for a material fact at an action boundary (`maxAgeSeconds`); older facts make the action fail with `CONTEXT_STALE` until refreshed. No atomic lock over Jira, Graph or external state is implied.
- **Canonical identifier:** `maxAgeSeconds` / `CONTEXT_STALE`
- **Owner:** S05
- **SRS:** §7.20

## G

### Graph connector object

- **Definition:** R3 object that ProcedureOS publishes to Teamwork Graph through a Graph connector.
- **Canonical identifier:** `graph_connector_objects` / `gco_`
- **Owner:** S15
- **SRS:** §13.4

### Grounding class

- **Definition:** How an extracted item is supported by the source: `EXPLICIT_SOURCE`, `INFERRED_INTERPRETATION` or `UNGROUNDED_SUGGESTION`.
- **Canonical identifier:** `GroundingClass`
- **Owner:** S07
- **SRS:** §7.7

## H

### Hold status

- **Definition:** Lifecycle of an operational hold: `ACTIVE`, `RELEASED` or `SUPERSEDED`.
- **Canonical identifier:** `HoldStatus`
- **Owner:** S14
- **SRS:** §10.4

### Hold target reference

- **Definition:** Typed reference to what an operational hold restricts (execution, step, scope or obligation), used with a controlled action kind by `HoldQuery`. A hold with `waivable=false` cannot be overridden.
- **Canonical identifier:** `HoldTargetRef` / `OperationalHoldView` / `HoldQuery`
- **Owner:** S14
- **SRS:** §9.2

### Honesty label

- **Definition:** Truth-status label on test results, reports, demo artifacts and PRs: `LIVE` (run against a real Atlassian site and deployed control plane with no fake adapter), `OFFLINE_FIXTURE` (run against fakes or fixtures) or `SYNTHETIC` (generated data). A `LIVE` result that captured an `OFFLINE_FIXTURE` fact fails as `HONESTY_VIOLATION`.
- **Canonical identifier:** `LIVE` / `OFFLINE_FIXTURE` / `SYNTHETIC`
- **Owner:** S21
- **SRS:** §21.4
- **Not to be confused with:** Data origin, Query method

## I

### Idempotency key

- **Definition:** Client-supplied key required on every mutating command, scoped to tenant, principal and command. The same key and payload replays the stored response, a different payload returns `IDEMPOTENCY_KEY_REUSED`; keys are kept 7 days for UI commands and permanently for external-effect intents.
- **Canonical identifier:** `idempotency_records` / `idempotencyKey`
- **Owner:** S02
- **SRS:** §9.2
- **Not to be confused with:** Correlation ID

### Impact outcome

- **Definition:** Result of change impact analysis for a target: `UNCHANGED`, `AFFECTED` or `UNABLE_TO_DETERMINE`, always kept as three distinct outcomes.
- **Canonical identifier:** `ImpactOutcome`
- **Owner:** S14
- **SRS:** §10.4

### Impact target kind

- **Definition:** Kind of target a change impact assesses: `NEW_EXECUTIONS`, `EXECUTION_IN_PROGRESS`, `COMPLETED_EXECUTION` or `CURRENT_QUALIFICATION`.
- **Canonical identifier:** `ImpactTargetKind`
- **Owner:** S14
- **SRS:** §10.4

### Improvement proposal

- **Definition:** Analyst-authored suggestion derived from process intelligence; it never publishes or changes a procedure itself and goes through normal review.
- **Canonical identifier:** `improvement_proposals` / `ipp_`
- **Owner:** S18
- **SRS:** §7.16

### Inbound event

- **Definition:** Dedupe-ledger row for an event the control plane receives (Forge product or lifecycle event, internal delivery or reconciliation), keyed so duplicates and stale out-of-order deliveries are ignored.
- **Canonical identifier:** `inbound_events` / `ibe_`
- **Owner:** S02
- **SRS:** §16.4
- **Not to be confused with:** Domain event, Outbox event

### Industry module

- **Definition:** Extension that registers an industry package (PDL templates, fact derivers, evidence contracts, forms and UI contributions) through the extension registry; core packages never import it.
- **Canonical identifier:** `IndustryModule` / `industry_package_installations` / `ipi_`
- **Owner:** S19
- **SRS:** §5.2

### Installation context

- **Definition:** One Forge installation of the app into a product (Jira, Confluence or JSM) on a site and environment. Several installation contexts link to one tenant.
- **Canonical identifier:** `tenant_installations` / `ins_`
- **Owner:** S03
- **SRS:** §7.1
- **Not to be confused with:** Tenant

### Instrumentation boundary

- **Definition:** Declared scope of the data behind an analytics result: `PROCEDUREOS_EVENTS_ONLY`, `NAMED_CONNECTED_SYSTEMS` or `COMBINED`; every metric states its boundary.
- **Canonical identifier:** `InstrumentationBoundary`
- **Owner:** S18
- **SRS:** §7.16

### Integration connection

- **Definition:** Tenant configuration of a connected system or adapter, such as a Jira project and issue type or an external target, with status, health and secret references; the secrets themselves stay in the secret manager.
- **Canonical identifier:** `integration_connections` / `ixn_` / `adapter_health`
- **Owner:** S15
- **SRS:** §7.15

### Integration job

- **Definition:** Tracked external side effect with an intent recorded before invocation, an idempotency key, receipts and reconciliation, so retries never duplicate the effect.
- **Canonical identifier:** `integration_jobs` / `ijb_`
- **Owner:** S15
- **SRS:** §7.15
- **Not to be confused with:** External decision application, Dead-letter item

### Integration job status

- **Definition:** Lifecycle of an integration job: `INTENT_RECORDED`, `DISPATCHED`, `SUCCEEDED`, `FAILED_RETRYABLE`, `FAILED_PERMANENT`, `UNKNOWN`, `RECONCILED` or `DEAD_LETTERED`.
- **Canonical identifier:** `IntegrationJobStatus`
- **Owner:** S15
- **SRS:** §7.15
- **Not to be confused with:** External application status

### Interface milestone

- **Definition:** Program-level cross-spec dependency (`IF-nn`) with exactly one owning spec, a definition of done and an R1 target date; specs depend on each other only through these milestones.
- **Canonical identifier:** `IF-nn`
- **Owner:** S00
- **SRS:** —

### Invariant

- **Definition:** Cross-cutting property (`INV-01` to `INV-15`) that every spec's tests must preserve, such as tenant derived only from a verified FIT or activated obligations never disappearing; S21 owns the global invariant suite.
- **Canonical identifier:** `INV-nn`
- **Owner:** S00
- **SRS:** §18.2

### IR (intermediate representation)

- **Definition:** Canonical, validated and hashed compiled form of a PDL procedure that the runtime executes; the runtime never interprets source YAML.
- **Canonical identifier:** `ProcedureIR`
- **Owner:** S06
- **SRS:** §8.6
- **Not to be confused with:** PDL (Procedure Definition Language)

## J

### Join policy

- **Definition:** Semantics of a `parallel_join`: `all`, `any` or `n_of_m`. Ambiguous join semantics fail compilation, and each branch keeps its own state and evidence.
- **Canonical identifier:** `JoinPolicy`
- **Owner:** S10
- **SRS:** §9.3

### Judge environment

- **Definition:** The `prod` control-plane deployment with the Forge production environment used by judges, frozen at the RC freeze (21 Dec 2026, 18:00 PT) until judging ends; post-submission work continues in dev and staging.
- **Canonical identifier:** `prod` / `POS_PROD_FREEZE`
- **Owner:** S23
- **SRS:** §20.1

## L

### Legal hold

- **Definition:** A preservation order on records (tenant, execution, evidence, qualification record, procedure version or audit range) that blocks deletion, purge and replacement with `LEGAL_HOLD_ACTIVE`.
- **Canonical identifier:** `legal_holds` / `lgh_` / `LegalHoldQuery`
- **Owner:** S12
- **SRS:** §11.3
- **Not to be confused with:** Operational hold

### Loop policy

- **Definition:** Declared bound, termination guard and exit reason for any cycle in a procedure graph. A cycle without one fails compilation, and the runtime records iteration counts and exit reasons.
- **Canonical identifier:** —
- **Owner:** S06
- **SRS:** §9.4

## M

### Mapping method

- **Definition:** How a subject mapping was established: `STABLE_ID_EXACT`, `REVIEWED_MAPPING` or `UNREVIEWED_CANDIDATE`. Only the first two establish applicability.
- **Canonical identifier:** `MappingMethod`
- **Owner:** S05
- **SRS:** §7.20

### Material change

- **Definition:** A change that affects execution semantics, obligations, evidence, approvals or scope, flagged `material: true` on its diff entry. Material changes need explicit review and are never applied silently to running work.
- **Canonical identifier:** `material`
- **Owner:** S06
- **SRS:** §10.2
- **Not to be confused with:** Change class

### Metric definition

- **Definition:** Immutable, versioned definition of an analytics measure (formula, cohort rules, boundary) that every reported metric cites.
- **Canonical identifier:** `metric_definitions` / `mtd_`
- **Owner:** S18
- **SRS:** §7.16

### Migration application

- **Definition:** Immutable record of a migration plan applied transactionally to a run, with the bound revisions and the approving principal.
- **Canonical identifier:** `migration_applications` / `mga_`
- **Owner:** S14
- **SRS:** §10.3

### Migration plan

- **Definition:** Reviewed plan to move one in-progress execution to a target version that binds exact execution, decision, evidence and artifact revisions and hashes, node mappings and evidence treatment. Any change to a bound input before apply makes it stale (`MIGRATION_PLAN_STALE`).
- **Canonical identifier:** `migration_plans` / `mig_`
- **Owner:** S14
- **SRS:** §10.3
- **Not to be confused with:** Change disposition, Version pinning

### Migration plan status

- **Definition:** Lifecycle of a migration plan: `DRAFT`, `PENDING_APPROVAL`, `APPROVED`, `APPLIED`, `REJECTED` or `INVALIDATED_STALE`.
- **Canonical identifier:** `MigrationPlanStatus`
- **Owner:** S14
- **SRS:** §10.4

## N

### Node mapping class

- **Definition:** How a node of the source version maps to the target version in a migration: `UNCHANGED`, `ADDED`, `REMOVED`, `MODIFIED`, `SPLIT`, `MERGED` or `INCOMPATIBLE`.
- **Canonical identifier:** `NodeMappingClass`
- **Owner:** S14
- **SRS:** §10.3

### Node type

- **Definition:** PDL node kinds (lowercase): `start`, `human_task`, `approval`, `decision`, `service_action`, `validation`, `evidence_collection`, `wait`, `parallel_split`, `parallel_join`, `subprocedure`, `compensation` and `end`.
- **Canonical identifier:** `NodeType`
- **Owner:** S06
- **SRS:** §8.3
- **Not to be confused with:** Step execution

### Non-waivable blocker

- **Definition:** A finding, fact or hold that no waiver, pinned-version continuation or disposition can override; it forces the hold or resolution path.
- **Canonical identifier:** `NON_WAIVABLE_BLOCKER` / `nonWaivableBlocker`
- **Owner:** S13
- **SRS:** §7.21
- **Not to be confused with:** Waiver

### Notification

- **Definition:** Delivery record of a task, approval or reminder message to a recipient, with status.
- **Canonical identifier:** `notifications` / `ntf_`
- **Owner:** S11
- **SRS:** §7.12

## O

### Object store

- **Definition:** Kernel port (`put`, `get`, `head`, `delete`, `presignPut`, `presignGet`, `deletePrefix`) over S3-compatible storage, MinIO locally, with tenant-prefixed keys. Evidence files, audit archives and other large content live here instead of in PostgreSQL.
- **Canonical identifier:** `ObjectStore`
- **Owner:** S02
- **SRS:** §11.2
- **Not to be confused with:** Evidence object

### Obligation

- **Definition:** A stable, typed requirement (evidence, review or approval) that a decision activates for an execution. Once activated it never disappears; it ends only as `SATISFIED`, `WAIVED`, `RETIRED` by an authorized disposition, or `TRANSFERRED` by migration.
- **Canonical identifier:** `execution_obligations` / `obl_`
- **Owner:** S10
- **SRS:** §7.20
- **Not to be confused with:** Evidence contract, Assignment

### Obligation lifecycle

- **Definition:** Whether an obligation is a pre-decision `EXECUTION_GATE` or an ongoing `QUALIFICATION_CONDITION` that is tracked on the current qualification after the run closes.
- **Canonical identifier:** `ObligationLifecycle`
- **Owner:** S10
- **SRS:** §7.21

### Obligation retirement

- **Definition:** Authorized disposition under `obligation.dispose` that retires an activated obligation or accepts prior satisfaction under the published policy, preserving the activating facts, reason, principal and superseding decision.
- **Canonical identifier:** `obligation.dispose` / `RETIRED`
- **Owner:** S10
- **SRS:** §7.20
- **Not to be confused with:** Waiver

### Obligation status

- **Definition:** Status of an obligation: `ACTIVE`, `SATISFIED`, `REQUIRES_REVIEW`, `WAIVED`, `RETIRED`, `BREACHED` or `TRANSFERRED`. `RETIRED` needs an authorized disposition, `BREACHED` applies only to qualification conditions and `TRANSFERRED` only to migration.
- **Canonical identifier:** `ObligationStatus`
- **Owner:** S10
- **SRS:** §7.20

### Operational hold

- **Definition:** A separate restriction that blocks specified controlled actions on a target without rewriting its pinned procedure. It is released only through its permitted explicit release path once release conditions are met, never implicitly by publication, an unrelated approval or an integration callback.
- **Canonical identifier:** `operational_holds` / `hld_`
- **Owner:** S14
- **SRS:** §10.4
- **Not to be confused with:** Suspension, Legal hold

### Org unit

- **Definition:** R3 business unit, site, department, plant or location in a tenant hierarchy, used for scoping configuration and analytics.
- **Canonical identifier:** `org_units` / `org_`
- **Owner:** S03
- **SRS:** §7.1

### Outbox event

- **Definition:** Row written in the same transaction as a state change and its audit event and published later by the worker, so an event is never lost or emitted without its state change (transactional outbox).
- **Canonical identifier:** `outbox_events` / `obx_` / `OutboxWriter`
- **Owner:** S02
- **SRS:** §16.4
- **Not to be confused with:** Inbound event, Audit event

## P

### PDL (Procedure Definition Language)

- **Definition:** The typed, declarative procedure language, authored in YAML with canonical JSON serialization; Zod schemas in `packages/pdl` are the source of truth. Its `schemaVersion` is independent of the procedure release version and of the SRS version.
- **Canonical identifier:** `packages/pdl` / `schemaVersion`
- **Owner:** S06
- **SRS:** §8.1
- **Not to be confused with:** IR (intermediate representation)

### Permission key

- **Definition:** A dot.case permission evaluated by `AuthorizationService` together with resource facts and SoD rules. Families: `tenant.*` and other admin keys (`roles.manage`, `integrations.manage`, `retention.manage`, `demo.manage`), `procedure.*`, `source.*`, testing (`test.run`, `sandbox.compare`, `decision.replay`), `execution.*`, `approval.decide`, `evidence.*`, `deviation.*` and `waiver.*`, `qualification.*` and `scope.resolve.override`, `change.*` and `hold.*`, `migration.*`, `audit.read` and `dossier.export`, `analytics.*`, `validation.manage` and `claims.publish`, `agent.use`, `workspace.use`, `views.share`, `obligation.dispose` and `ai.use`.
- **Canonical identifier:** `PermissionKey`
- **Owner:** S03
- **SRS:** §4.2
- **Not to be confused with:** Role template

### Persona

- **Definition:** A stakeholder role from SRS §4.1 or §21.1, such as Procedure Author or Supplier Quality Reviewer, used for UX design and test identities. A persona is not a permission and grants nothing.
- **Canonical identifier:** —
- **Owner:** S03
- **SRS:** §4.1
- **Not to be confused with:** Role template, Principal

### Prefixed ID

- **Definition:** Every ProcedureOS identifier is a ULID with a type prefix such as `run_`, `obl_` or `hld_`, generated by `IdGenerator`; `sbxid_` is reserved for sandbox-only synthetic IDs. Atlassian identifiers are stored only as external references, and display names are never identifiers.
- **Canonical identifier:** `PrefixedId` / `IdGenerator` / `sbxid_`
- **Owner:** S02
- **SRS:** —

### Principal

- **Definition:** The verified actor of a request, derived only from the FIT: `USER`, `AGENT_ON_BEHALF_OF_USER`, `APP` or `SYSTEM_JOB`. Identity fields in a request body are ignored and logged as a security signal.
- **Canonical identifier:** `PrincipalRef`
- **Owner:** S03
- **SRS:** §4.2
- **Not to be confused with:** Persona, Access context

### Principal policy

- **Definition:** Normative table (S00 §7.4 and §19.9) of which principal types may perform which operations, for example reading Atlassian content for display only as the user and running controlled commands only as an authorized `USER`. S03 and the Atlassian gateway both enforce it.
- **Canonical identifier:** `contracts/src/iam/principal-policy.ts`
- **Owner:** S03
- **SRS:** §13.7
- **Not to be confused with:** Authorization decision

### Procedure

- **Definition:** Stable identity of a governed procedure (key, owner, status) across all its drafts and versions.
- **Canonical identifier:** `procedures` / `prc_`
- **Owner:** S09
- **SRS:** §7.10
- **Not to be confused with:** Procedure version, Source

### Procedure approval

- **Definition:** Immutable publication approval of a candidate version by a reviewer or publisher, used by the publication gate and SoD rules.
- **Canonical identifier:** `procedure_approvals` / `pap_`
- **Owner:** S09
- **SRS:** §7.10
- **Not to be confused with:** Approval record

### Procedure draft

- **Definition:** Mutable, autosaved PDL document under authoring, with immutable draft revisions. A draft can be compiled and tested in the sandbox but never executed live.
- **Canonical identifier:** `procedure_drafts` / `drf_` / `procedure_draft_revisions` / `drv_`
- **Owner:** S09
- **SRS:** §7.10
- **Not to be confused with:** Agent draft, Procedure version

### Procedure lifecycle state

- **Definition:** Lifecycle of a procedure version: `DRAFT`, `IN_REVIEW`, `APPROVED`, `PUBLISHED`, `SUPERSEDED`, `SUSPENDED` or `RETIRED`.
- **Canonical identifier:** `ProcedureLifecycleState`
- **Owner:** S09
- **SRS:** §7.10
- **Not to be confused with:** Execution state, Suspension

### Procedure review

- **Definition:** Review of a submitted candidate version (diagnostics, diffs, tests and clause coverage) with outcome and comments, preceding publication.
- **Canonical identifier:** `procedure_reviews` / `prv_`
- **Owner:** S09
- **SRS:** §7.10
- **Not to be confused with:** Change review

### Procedure test

- **Definition:** A typed, fixture-based test case for a procedure and the sandbox test runs that execute it; results gate publication and runs have no live side effects.
- **Canonical identifier:** `procedure_tests` / `tst_` / `procedure_test_runs` / `trn_`
- **Owner:** S09
- **SRS:** §7.9
- **Not to be confused with:** Execution run

### Procedure version

- **Definition:** Immutable published artifact of a procedure: semantic release version, canonical PDL and IR, compiler and schema versions, dependencies, source references, test results, approvals, effective time and content hash.
- **Canonical identifier:** `procedure_versions` / `pv_`
- **Owner:** S09
- **SRS:** §10.1
- **Not to be confused with:** Revision, Procedure draft

### Provenance class

- **Definition:** Origin class of a fact: `AUTHORITATIVE_SOURCE`, `USER_PROVIDED`, `DERIVED`, `AI_SUGGESTION` or `UNVERIFIED_EXTERNAL`.
- **Canonical identifier:** `ProvenanceClass`
- **Owner:** S05
- **SRS:** §7.3

### Pseudonym

- **Definition:** Keyed hash of an Atlassian accountId used instead of the raw identifier: `principalHash` in telemetry and per-tenant pseudonyms from the `Pseudonymizer` in analytics and validation data.
- **Canonical identifier:** `Pseudonymizer` / `principalHash` / `psn_`
- **Owner:** S02
- **SRS:** §17.1
- **Not to be confused with:** Principal

### Publication gate

- **Definition:** Server-side checks that block publishing a version with `PUBLICATION_BLOCKED`: compiler errors, failing tests, unresolved material clauses, missing reviews or SoD violations.
- **Canonical identifier:** `PUBLICATION_BLOCKED`
- **Owner:** S09
- **SRS:** §7.10

### Purge run

- **Definition:** Immutable record of a retention or tenant-deletion purge with per-table counts, legal-hold skips and outcome.
- **Canonical identifier:** `purge_runs` / `pur_`
- **Owner:** S22
- **SRS:** §11.3

## Q

### Qualification disposition

- **Definition:** Current permitted disposition for one qualification scope: `PENDING`, `QUALIFIED`, `QUALIFIED_WITH_RESTRICTIONS`, `ON_HOLD`, `SUSPENDED`, `EXPIRED` or `REVOKED`. It changes only through separate authorized commands and never rewrites a historical execution.
- **Canonical identifier:** `QualificationDisposition`
- **Owner:** S13
- **SRS:** §9.1.1
- **Not to be confused with:** Execution completion, Change disposition

### Qualification record

- **Definition:** Current operational record of a scoped qualification: scope version, disposition, validity interval, restrictions, governing version, execution and decision references, authority mode and external status. Supersession uses `is_current` and `superseded_by`.
- **Canonical identifier:** `qualification_records` / `qlr_`
- **Owner:** S13
- **SRS:** §7.21
- **Not to be confused with:** Execution run

### Qualification restriction

- **Definition:** First-class, typed condition on a restricted qualification with expiry and responsible owner; failure or expiry triggers the configured hold or requalification policy.
- **Canonical identifier:** `qualification_restrictions` / `qrs_`
- **Owner:** S13
- **SRS:** §7.21

### Qualification scope

- **Definition:** Versioned, hashed definition of exactly what a qualification covers: tenant, supplier legal entity, supplier site, receiving plant, subject kind and identifier with revision or controlled membership. A missing dimension is unresolved, never a wildcard.
- **Canonical identifier:** `qualification_scopes` / `qsc_` / `qualification_scope_members`
- **Owner:** S13
- **SRS:** §7.21
- **Not to be confused with:** Scope reference

### Qualification subject kind

- **Definition:** What a qualification scope is about: `COMPONENT_REVISION`, `COMPONENT_FAMILY` or `MANUFACTURING_PROCESS`.
- **Canonical identifier:** `QualificationSubjectKind`
- **Owner:** S13
- **SRS:** §7.21

### Quality finding

- **Definition:** The manufacturing meaning of a linked Jira or source quality record such as an NCR or CAPA: source identity and version, severity, affected scope references and separate domain states.
- **Canonical identifier:** `quality_findings` / `qfd_`
- **Owner:** S13
- **SRS:** §7.21
- **Not to be confused with:** Deviation

### Query method

- **Definition:** How a fact was obtained: `TEAMWORK_GRAPH`, `DIRECT_SOURCE_API`, `HUMAN_PROVIDED` or `OFFLINE_FIXTURE`. `OFFLINE_FIXTURE` never appears in `LIVE` data, and a direct-source fallback never counts as Teamwork Graph evidence.
- **Canonical identifier:** `QueryMethod`
- **Owner:** S05
- **SRS:** §7.20
- **Not to be confused with:** Data origin, Honesty label

## R

### Reference target record

- **Definition:** Record kept by the explicitly labeled reference adapter that stands in for an ERP in demo and judge environments; its success shows adapter behavior, not production ERP operation.
- **Canonical identifier:** `reference_target_records` / `rtr_`
- **Owner:** S13
- **SRS:** §7.22
- **Not to be confused with:** External decision application

### Release gate

- **Definition:** Lettered submission gate (Gate A to Gate N) with an owning spec and a required evidence artifact, some of which must be proven live.
- **Canonical identifier:** `Gate A`
- **Owner:** S00
- **SRS:** §20.4

### Release track

- **Definition:** Delivery track: `R1` (Codegeist submission, 22 Dec 2026), `R2` (production GA) and `R3` (advanced capability). An R1 item counts as done only when its acceptance criteria pass on a fresh install.
- **Canonical identifier:** `R1` / `R2` / `R3`
- **Owner:** S00
- **SRS:** §20.1

### Reminder schedule

- **Definition:** Reminder and escalation timing for an open assignment.
- **Canonical identifier:** `reminder_schedules` / `rms_`
- **Owner:** S11
- **SRS:** §7.12

### Requalification case

- **Definition:** Linked case opened when a change, finding, expiry or effectiveness failure affects a current qualification. It updates the current disposition through an authorized command and leaves the original dossier unchanged.
- **Canonical identifier:** `requalification_cases` / `rqc_`
- **Owner:** S13
- **SRS:** §7.21

### Restricted qualification

- **Definition:** Disposition `QUALIFIED_WITH_RESTRICTIONS`, which the reference policy allows only when expressly waivable conditions, accepted containment evidence, independent quality review, an authorized disposition, scope and expiry are all satisfied. Open NCR and CAPA references and follow-up obligations stay attached.
- **Canonical identifier:** `QUALIFIED_WITH_RESTRICTIONS`
- **Owner:** S13
- **SRS:** §7.21

### Retention policy

- **Definition:** Tenant policy per retention category (delete, anonymize or retain indefinitely) applied by purge runs and honoring legal holds; confirming a destructive policy needs a second person.
- **Canonical identifier:** `retention_policies` / `rtn_`
- **Owner:** S22
- **SRS:** §11.3

### Review item

- **Definition:** An ambiguity, conflict or ungrounded suggestion raised by extraction that a human must resolve before publication.
- **Canonical identifier:** `review_items` / `rvi_`
- **Owner:** S07
- **SRS:** §7.7

### Revision

- **Definition:** Monotonic `revision` counter on every mutable aggregate row, incremented on each mutation. Commands carry expected revisions, and a mismatch returns `CONFLICT_STALE_REVISION` with no partial effects.
- **Canonical identifier:** `revision` / `expected`
- **Owner:** S02
- **SRS:** §9.2
- **Not to be confused with:** Procedure version, Decision revision

### Role mapping

- **Definition:** Tenant binding of a PDL role key (`role-mapping:<key>`, for example `role-mapping:supplier-quality`) to Atlassian users and groups, resolved at decision time and configured during setup.
- **Canonical identifier:** `role_mappings` / `rmp_`
- **Owner:** S03
- **SRS:** §8.5
- **Not to be confused with:** Role template, Subject mapping

### Role member

- **Definition:** Membership of a user or group in a tenant role, with optional scope and validity interval.
- **Canonical identifier:** `role_members` / `rmb_`
- **Owner:** S03
- **SRS:** §4.2
- **Not to be confused with:** Assignment

### Role template

- **Definition:** One of the default, customizable tenant roles: `ORG_ADMIN`, `INTEGRATION_ADMIN`, `PROCEDURE_OWNER`, `PROCEDURE_AUTHOR`, `PROCEDURE_REVIEWER`, `PUBLISHER_CONTROL_OWNER`, `OPERATIONS_MANAGER`, `PARTICIPANT`, `APPROVER`, `AUDITOR` and `PROCESS_ANALYST`. Holding `tenant.admin` does not imply authority for controlled business decisions.
- **Canonical identifier:** `roles` / `rol_`
- **Owner:** S03
- **SRS:** §4.1
- **Not to be confused with:** Persona, Role mapping

### Row-level security

- **Definition:** PostgreSQL RLS on every tenant table using `SET LOCAL app.tenant_id` from the TrustedContext and forced for application roles, so a query without a tenant setting returns no rows.
- **Canonical identifier:** `kernel.apply_tenant_rls` / `app.tenant_id`
- **Owner:** S02
- **SRS:** §11.2

### Runtime timer

- **Definition:** Durable delayed job for waits, due dates, escalations and wake-ups, so long-running executions never depend on a live request or function invocation.
- **Canonical identifier:** `runtime_timers` / `tmr_`
- **Owner:** S10
- **SRS:** §9.6

## S

### Sandbox comparison

- **Definition:** Permission-filtered comparison of two sandbox evaluations that holds version, rules, scope and user inputs constant and shows the changed fact, rule outcome and obligation and evidence differences. It creates no live effect and is labeled `SANDBOX`.
- **Canonical identifier:** `sandbox_comparisons` / `sbx_`
- **Owner:** S09
- **SRS:** §7.20
- **Not to be confused with:** Decision replay

### Saved view

- **Definition:** A user's saved list filters and sort order, optionally shared with `views.share`; results are always recomputed as the viewer.
- **Canonical identifier:** `saved_views` / `svw_` / `user_preferences`
- **Owner:** S17
- **SRS:** §14.3

### Scope reference

- **Definition:** Canonical typed reference to a subject scope (`ScopeRef`, S05 design §4.2), shared by context resolution, qualification and holds.
- **Canonical identifier:** `ScopeRef`
- **Owner:** S05
- **SRS:** §7.21
- **Not to be confused with:** Qualification scope

### Semantic diff

- **Definition:** Version-to-version comparison of compiled procedures that classifies each change by diff class and materiality; it drives review highlighting, change impact and migration planning.
- **Canonical identifier:** `SemanticDiff` / `DiffClass`
- **Owner:** S06
- **SRS:** §10.2

### Separation of duties

- **Definition:** Configurable SoD rules evaluated with every relevant authorization: requester is not approver, performer is not sole approver, author does not publish alone, no group proxy without an explicit grant, and others. A violation returns `SOD_VIOLATION`.
- **Canonical identifier:** `sod_policies` / `sod_` / `SodRuleKey`
- **Owner:** S03
- **SRS:** §4.3
- **Not to be confused with:** Authorization decision

### Simulation model

- **Definition:** R3 discrete-event model built from explicit assumptions and historical distributions; its results are labeled simulations and never presented as forecasts of savings.
- **Canonical identifier:** `simulation_models` / `sim_`
- **Owner:** S18
- **SRS:** §7.16

### Skipped step

- **Definition:** Step state `SKIPPED`: the step's branch was not applicable, so its obligations were never activated and no governance exception occurred.
- **Canonical identifier:** `SKIPPED`
- **Owner:** S10
- **SRS:** §9.1
- **Not to be confused with:** Waived step

### Snapshot purpose

- **Definition:** Why a context snapshot was resolved: `CHECKPOINT`, `PREVIEW`, `ON_DEMAND`, `BACKGROUND_REFRESH`, `SANDBOX` or `DISCOVERY`. Only checkpoint snapshots, or an adopted on-demand snapshot, can support a controlled action.
- **Canonical identifier:** `SnapshotPurpose`
- **Owner:** S05
- **SRS:** §9.7
- **Not to be confused with:** Checkpoint kind

### Source

- **Definition:** A registered source document, such as a Confluence SOP page, identified by external ID and tracked version. ProcedureOS references it and never writes back to it.
- **Canonical identifier:** `sources` / `src_`
- **Owner:** S04
- **SRS:** §7.4
- **Not to be confused with:** Procedure

### Source clause

- **Definition:** Immutable clause with a stable anchor and text span, segmented from a source snapshot; drafts, rules and obligations trace back to it.
- **Canonical identifier:** `source_clauses` / `cls_`
- **Owner:** S04
- **SRS:** §7.4

### Source drift

- **Definition:** A newer source version detected by product event, reconciliation or manual refresh and announced as `SourceVersionDetected`. It opens a change review and never silently rewrites or publishes a procedure.
- **Canonical identifier:** `SourceVersionDetected` / `source_sync_state`
- **Owner:** S04
- **SRS:** §10.4
- **Not to be confused with:** Material change

### Source snapshot

- **Definition:** Immutable, hashed capture of one source version, with content reference and retrieval time, from which clauses and drafts are derived.
- **Canonical identifier:** `source_snapshots` / `snp_`
- **Owner:** S04
- **SRS:** §7.4
- **Not to be confused with:** Context snapshot

### Source upload

- **Definition:** R2 source document uploaded directly instead of imported from Confluence; it stays in quarantine until scanned and is then imported like any other source.
- **Canonical identifier:** `source_uploads` / `upl_`
- **Owner:** S04
- **SRS:** §7.4

### Spike

- **Definition:** Time-boxed Phase-0 verification (`SPK-01` to `SPK-06`) of Atlassian platform or library behavior; its report confirms or contradicts the verification flags that depend on it.
- **Canonical identifier:** `SPK-nn`
- **Owner:** S00
- **SRS:** §25

### Step execution

- **Definition:** Per-node execution state of a run (state, assignee, attempt). Completing it requires prerequisites, authorization, required inputs, evidence and current revisions; a Jira issue being Done is not enough.
- **Canonical identifier:** `step_executions` / `stp_`
- **Owner:** S10
- **SRS:** §9.1
- **Not to be confused with:** Node type, Execution issue link

### Step input

- **Definition:** Immutable, hashed form submission for a step with per-field provenance; values from `RESTRICTED` fields are stored encrypted.
- **Canonical identifier:** `step_inputs` / `sin_`
- **Owner:** S11
- **SRS:** §7.12

### Step state

- **Definition:** Node-level state: `LOCKED`, `READY`, `ASSIGNED`, `IN_PROGRESS`, `WAITING_APPROVAL`, `WAITING_EXTERNAL`, `COMPLETED`, `SKIPPED`, `WAIVED`, `BLOCKED`, `FAILED` or `CANCELLED`.
- **Canonical identifier:** `StepState`
- **Owner:** S10
- **SRS:** §9.1
- **Not to be confused with:** Execution state

### Subject mapping

- **Definition:** Versioned mapping between canonical supplier, site, plant or part identities and external source IDs, with mapping method, reviewer and validity interval; an unresolved mapping yields `SCOPE_AMBIGUOUS`.
- **Canonical identifier:** `subject_mappings` / `smp_`
- **Owner:** S05
- **SRS:** §7.20
- **Not to be confused with:** Role mapping

### Subprocedure

- **Definition:** A `subprocedure` node that starts a version-pinned child execution with parent-child linkage.
- **Canonical identifier:** `subprocedure`
- **Owner:** S10
- **SRS:** §8.3

### Support bundle

- **Definition:** Redacted, short-lived diagnostic archive (versions, environment, correlation IDs, sanitized errors, integration health) prepared for support and classified RESTRICTED.
- **Canonical identifier:** `support_bundles` / `sbn_`
- **Owner:** S22
- **SRS:** §17.3

### Surface

- **Definition:** The entry point of a request recorded in the TrustedContext: `UI_GLOBAL_PAGE`, `UI_PROJECT_PAGE`, `UI_ISSUE_PANEL`, `UI_MACRO`, `UI_ADMIN`, `ROVO_ACTION`, `MCP_TOOL`, `PRODUCT_TRIGGER`, `LIFECYCLE`, `SCHEDULED` or `WORKER`.
- **Canonical identifier:** `Surface`
- **Owner:** S02
- **SRS:** §13.1

### Suspension

- **Definition:** `SUSPENDED` as a procedure lifecycle state (a publisher stops new use of a version) or as a qualification disposition. Both are recorded states of the object itself, unlike an operational hold, which is a separate restriction on actions.
- **Canonical identifier:** `SUSPENDED` / `ProcedureVersionSuspended`
- **Owner:** S09
- **SRS:** §7.10
- **Not to be confused with:** Operational hold

### System job principal

- **Definition:** Principal type for worker jobs that continue work a user command already authorized (`SYSTEM_JOB` with a job key and optional `onBehalfOf`). Allowed continuations are listed in the `CONTINUATIONS` registry, and a system job never starts a controlled action.
- **Canonical identifier:** `SYSTEM_JOB` / `CONTINUATIONS`
- **Owner:** S03
- **SRS:** §13.7
- **Not to be confused with:** App principal

## T

### Teamwork Graph discovery

- **Definition:** Querying Atlassian Teamwork Graph through supported curated or persisted queries with declared object scopes to find candidate relationships. Results are hints that can add candidate facts needing authoritative verification, but can never establish coverage or a negative fact.
- **Canonical identifier:** `TEAMWORK_GRAPH` / `graph_query_registry` / `requestTeamworkGraph`
- **Owner:** S05
- **SRS:** §13.4
- **Not to be confused with:** Authoritative negative fact

### Tenant

- **Definition:** The isolation boundary: one Atlassian site (`cloudId`) in one Forge environment, with one or more linked installation contexts. The tenant ID is derived only from verified FIT claims.
- **Canonical identifier:** `tenants` / `tnt_` / `TenantId`
- **Owner:** S03
- **SRS:** §7.1
- **Not to be confused with:** Installation context, Demo namespace

### Tenant export

- **Definition:** R2 data-controller export of all ProcedureOS-stored tenant data, requiring `tenant.admin` plus confirmation by a second person; never available to agents and distinct from permission-filtered dossiers.
- **Canonical identifier:** `tenant_exports` / `tex_`
- **Owner:** S22
- **SRS:** §11.3
- **Not to be confused with:** Dossier

### Tenant settings

- **Definition:** Tenant configuration such as organization name, timezone, language, operational calendar, AI opt-in and sample-data options, changed only through audited commands.
- **Canonical identifier:** `tenant_settings`
- **Owner:** S03
- **SRS:** §7.1

### Tenant status

- **Definition:** Lifecycle of a tenant: `PROVISIONING`, `ACTIVE`, `SUSPENDED`, `UNINSTALLED`, `PENDING_DELETION` or `DELETED` (tombstone).
- **Canonical identifier:** `TenantStatus`
- **Owner:** S03
- **SRS:** §7.1

### Tenant user

- **Definition:** Cached record of an Atlassian accountId known to a tenant, with status and a display-name cache; emails are never stored.
- **Canonical identifier:** `tenant_users`
- **Owner:** S03
- **SRS:** §11.1

### Test estate

- **Definition:** The Atlassian sites (DEV-1, DEV-2, STG, JUDGE-REHEARSAL-n), role-named test users and groups used for live tests, listed without secrets or real email addresses.
- **Canonical identifier:** `docs/dev/test-estate.yaml` / `TestEstate`
- **Owner:** S01
- **SRS:** §18.1

### Tool catalog version

- **Definition:** Global, immutable version of the agent tool catalog (tool keys, classes and schemas) exposed to Rovo and MCP; a ratified exception to the rule that every table carries `tenant_id`.
- **Canonical identifier:** `tool_catalog_versions` / `tcv_`
- **Owner:** S16
- **SRS:** §13.6

### TrustedContext

- **Definition:** Server-derived request context built only from verified FIT claims and registries: tenant, installation, cloudId, environment, principal, surface, token availability, correlation and causation IDs, locale, timezone and receipt time.
- **Canonical identifier:** `TrustedContext`
- **Owner:** S02
- **SRS:** §13.7
- **Not to be confused with:** UnboundContext, FIT (Forge Invocation Token)

### Tx

- **Definition:** Opaque transaction brand declared in `packages/contracts` with its concrete type in `packages/kernel`; ports that write receive it so state, audit and outbox commit together.
- **Canonical identifier:** `Tx`
- **Owner:** S02
- **SRS:** —

## U

### UnboundContext

- **Definition:** A TrustedContext without `tenantId` (surface `LIFECYCLE`), used only by lifecycle and installation handlers before the tenant mapping exists.
- **Canonical identifier:** `UnboundContext`
- **Owner:** S02
- **SRS:** §13.7
- **Not to be confused with:** TrustedContext

## V

### Validation session

- **Definition:** Recorded evaluation session with evidence type, target role, task, baseline, artifact versions, timings, assistance, observations and limitations; it contains participant data and is classified RESTRICTED.
- **Canonical identifier:** `validation_sessions` / `vss_`
- **Owner:** S20
- **SRS:** §27.1

### Verification flag

- **Definition:** Inline marker on a statement about Preview or fast-changing Atlassian behavior that names the spike which must confirm it (for example SPK-01); flags are tracked in the verify register, and dependent work is not done until the flag is resolved.
- **Canonical identifier:** `verify-register.yaml` / `VerifyRegisterEntry`
- **Owner:** S01
- **SRS:** §2.4

### Verification status

- **Definition:** Verification state of a context fact: `VERIFIED_BY_AUTHORITATIVE_SOURCE`, `DISCOVERED_UNVERIFIED`, `HUMAN_ASSERTED` or `NOT_VERIFIABLE`.
- **Canonical identifier:** `VerificationStatus`
- **Owner:** S05
- **SRS:** §7.20
- **Not to be confused with:** Evidence verification method

### Version pinning

- **Definition:** Rule that an execution stays on the procedure version selected at start until an approved migration is applied; publishing a newer version never migrates running work.
- **Canonical identifier:** `procedure_version_id` / `INV-03`
- **Owner:** S10
- **SRS:** §7.10
- **Not to be confused with:** Migration plan

### Version selection

- **Definition:** Server-side choice, at execution start, of the eligible published version by explicit applicability and effective-time rules. If none is eligible the start blocks with `NO_ELIGIBLE_VERSION` instead of falling back to an older version.
- **Canonical identifier:** `selectEligibleVersion` / `NO_ELIGIBLE_VERSION`
- **Owner:** S09
- **SRS:** §10.4

## W

### Waived step

- **Definition:** Step state `WAIVED`: an applicable requirement was not met, but an authorized person approved an exception through a waiver, and the original requirement stays on record.
- **Canonical identifier:** `WAIVED`
- **Owner:** S10
- **SRS:** §9.1
- **Not to be confused with:** Skipped step

### Waiver

- **Definition:** Authorized exception to a waivable requirement with explicit scope, reason, expiry, approver and a record of the original requirement. Non-waivable controls reject it with `WAIVER_NOT_PERMITTED`.
- **Canonical identifier:** `waivers` / `wvr_`
- **Owner:** S12
- **SRS:** §7.14
- **Not to be confused with:** Obligation retirement, Skipped step

### Waiver status

- **Definition:** Lifecycle of a waiver: `REQUESTED`, `APPROVED`, `REJECTED`, `EXPIRED` or `REVOKED`.
- **Canonical identifier:** `WaiverStatus`
- **Owner:** S12
- **SRS:** §7.14
