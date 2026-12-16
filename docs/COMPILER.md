# ProcedureOS compiler

The compiler (`@procedureos/compiler`, owner S06) turns a PDL 1.1 document into the canonical
procedure IR (IF-21) that the runtime executes. It is a pure, deterministic function of the
document, a resolution environment and the compiler options: the same inputs give the same
diagnostics, IR and hashes in any process. The control plane wraps it in the `compiler` module,
which stores every compilation and serves it to the procedure lifecycle (S09).

> Validation checks declared semantics; it does not prove that every business obligation in the
> source was captured. (`pos.compiler.semanticBoundary`, shown with every result.)

## Pipeline

| Stage              | What it checks                                                                                        |
| ------------------ | ----------------------------------------------------------------------------------------------------- |
| `parse`            | YAML or JSON syntax, size and depth limits, forbidden keys                                            |
| `schema`           | the PDL 1.1 schema; invalid subtrees are excluded so later stages still run                           |
| `normalize`        | defaults, qualified fact paths, node and edge indexes                                                 |
| `resolve`          | versioned references (`schema:`, `evidence:`, `action:` …) against the environment, clause provenance |
| `typecheck`        | expressions: types, three-valued logic, unknown handling                                              |
| `cfg`, `structure` | entry and terminals, reachability, dead ends, parallel regions                                        |
| `dataflow`         | definite assignment of variables and outputs                                                          |
| `decisions`        | rule sets: overlap, coverage, route classes, unknown outcomes                                         |
| `policy`           | evidence requirements and obligations                                                                 |
| `context`          | context contracts, fact coverage, revalidation checkpoints                                            |
| `ir`               | the canonical IR and its hashes, only when no `ERROR` remains                                         |

A compilation is `SUCCEEDED` when no `ERROR` diagnostic remains; it then carries the IR. Draft
compiles use `STANDARD` strictness; a candidate for publication compiles with `PUBLICATION`
strictness. In R1 compiles run inline in the API process (no worker pool).

## Hashes

| Hash           | Over                                                                                         |
| -------------- | -------------------------------------------------------------------------------------------- |
| `sourceHash`   | the canonical (RFC 8785) form of the parsed document                                         |
| `semanticHash` | the IR without labels, provenance, the compiler block and hashes; a label-only edit keeps it |
| `irHash`       | the IR without its hashes                                                                    |
| `lockfileHash` | the resolved dependencies                                                                    |
| `artifactHash` | IR, source, lockfile, compiler version and options hashes together                           |

## Service surface

- `validateProcedure` (command, `procedure.author`): compiles a draft at the revision the caller
  saw, stores the result once per draft revision, compiler version, options and environment, and
  emits `DraftCompiled`. Repeating it returns the stored compilation (`deduplicated: true`).
- `getCompilationResult` (query, `procedure.read`): a stored compilation, optionally with its
  first 200 diagnostics and its IR.
- `getDiagnosticCatalog` (query, `procedure.read`): every code below, with severity, stage, fix
  hint and docs anchor.
- `CompilerPort` and `SemanticDiffPort`: what S09 uses to compile a candidate at submission and
  to compare two published versions.

Compilations are stored insert-only in `compilation_results`, isolated per tenant.

## Semantic diff (IF-22)

`semanticDiff(from, to)` compares two IRs of the same procedure key and IR major version; other
pairs are `VALIDATION_FAILED`. Nodes map by ID (`UNCHANGED`, `MODIFIED`, `INCOMPATIBLE` when the
type changed) and through `replaces` (`SPLIT`, `MERGED`; a one-to-one replacement maps as
`MODIFIED` under the new ID); other nodes are `ADDED` or `REMOVED`. Expressions compare in
canonical form, and edges by their priority rank among siblings, so reordering the source without
changing the routing is no change.

Each change has a `DiffClass` and an advisory `material` flag:

| Class                        | Raised by                                                      | Material                                          |
| ---------------------------- | -------------------------------------------------------------- | ------------------------------------------------- |
| `NODE_ADDED`, `NODE_REMOVED` | nodes added, removed, retyped, split or merged                 | yes                                               |
| `DISPLAY_ONLY`               | labels, names, descriptions, provenance, release version       | no                                                |
| `ASSIGNMENT_CHANGED`         | roles, assignments, separation of duties                       | yes                                               |
| `IO_SCHEMA_CHANGED`          | inputs, outputs, variables, forms                              | yes, except an optional input no expression reads |
| `CONDITION_CHANGED`          | transitions, guards, node outcomes                             | yes                                               |
| `EVIDENCE_CHANGED`           | evidence requirements and contracts                            | yes                                               |
| `APPROVAL_POLICY_CHANGED`    | approval configuration, waivers                                | yes                                               |
| `ACTION_CHANGED`             | service actions, bindings, retries                             | yes                                               |
| `EXCEPTION_PATH_CHANGED`     | exceptions, SLA, timeouts, failure handling                    | yes                                               |
| `COMPLETION_CHANGED`         | `completion`                                                   | yes                                               |
| `DEPENDENCY_CHANGED`         | resolved dependencies                                          | only when the content hash changed                |
| `SCOPE_CHANGED`              | `qualificationScope`                                           | yes                                               |
| `CONTEXT_CONTRACT_CHANGED`   | context contract, facts, checkpoints, context-change policy    | yes                                               |
| `RULE_CHANGED`               | decision rules: conditions, routes, order, fallback            | yes                                               |
| `OBLIGATION_CHANGED`         | obligations                                                    | yes                                               |
| `DISPOSITION_POLICY_CHANGED` | permitted dispositions, restriction policy, decision authority | yes                                               |
| `EFFECTIVITY_CHANGED`        | effectivity and change-response policy                         | yes                                               |

`material: false` means the compiler detected no execution-semantic change. It does not mean the
change is safe to skip review; the reviewer decides. A diff is `identical` when every change is
`DISPLAY_ONLY`.

## Diagnostic codes

Every diagnostic carries a code, a severity, the stage that raised it, a JSON Pointer into the
document and a `docsAnchor` pointing at its entry here. `ERROR` diagnostics are never
suppressible. Placeholders such as `{limit}` are filled from the diagnostic's parameters. The
catalogue is defined in
[`packages/pdl/src/common/diagnostic-codes.ts`](../packages/pdl/src/common/diagnostic-codes.ts)
and [`packages/compiler/src/diagnostics.ts`](../packages/compiler/src/diagnostics.ts).

### Stage PARSE

#### DOCUMENT_TOO_DEEP

**ERROR** · not suppressible · S06-DR-002

Message: Nesting exceeds `{limit}` levels.

Fix: Flatten the nested structure.

#### DOCUMENT_TOO_LARGE

**ERROR** · not suppressible · S06-DR-001, S06-DR-002

Message: The document exceeds the limit of `{limit}` `{unit}`.

Fix: Reduce the document or split the procedure into subprocedures.

#### FORBIDDEN_KEY

**ERROR** · not suppressible · NFR-SEC-006, S06-DR-003

Message: Key "`{key}`" is not allowed in PDL.

Fix: Rename the "`{key}`" key.

#### MULTIPLE_DOCUMENTS

**ERROR** · not suppressible · CMP-001, S06-DR-002

Message: The text holds `{count}` YAML documents; a PDL source holds exactly one.

Fix: Keep one procedure per document and remove the other "---" sections.

#### PDL_PARSE_ERROR

**ERROR** · not suppressible · CMP-001, S06-DR-005

Message: Syntax error: `{detail}`

Fix: Fix the syntax at the reported position.

#### YAML_ALIAS_FORBIDDEN

**ERROR** · not suppressible · NFR-SEC-006, S06-DR-002

Message: YAML `{construct}` "`{name}`" is not allowed in PDL.

Fix: Write the value out in full instead of using anchors, aliases or merge keys.

#### YAML_DUPLICATE_KEY

**ERROR** · not suppressible · CMP-001, S06-DR-002

Message: Key "`{key}`" appears more than once in this mapping.

Fix: Remove one of the duplicate "`{key}`" keys.

#### YAML_TAG_FORBIDDEN

**ERROR** · not suppressible · NFR-SEC-006, S06-DR-002

Message: Explicit YAML tag "`{tag}`" is not allowed in PDL.

Fix: Remove the tag; values are typed by the PDL schema.

#### YAML_WARNING

**WARNING** · not suppressible · CMP-001, S06-DR-005

Message: YAML warning: `{detail}`

Fix: Fix the YAML at the reported position.

### Stage SCHEMA

#### DEPRECATED_FIELD

**WARNING** · suppressible · NFR-MAINT-006

Message: Field "`{field}`" is deprecated.

Fix: Use "`{replacement}`" instead.

#### DUPLICATE_IDENTIFIER

**ERROR** · not suppressible · PDL-005, S06-DR-009

Message: ID "`{id}`" is used more than once in `{namespace}`.

Fix: Rename one occurrence of "`{id}`".

#### FEATURE_NOT_ENABLED

**ERROR** · not suppressible · PDL-007, S06-DR-021

Message: `{construct}` requires the `{feature}` feature.

Fix: Remove `{construct}` or enable `{feature}`.

#### ID_STYLE

**HINT** · suppressible · PDL-005

Message: ID "`{id}`" is not lowerCamel.

Fix: Rename "`{id}`" to lowerCamel.

#### INVALID_ENUM_VALUE

**ERROR** · not suppressible · PDL-003

Message: "`{actual}`" is not an allowed value.

Fix: Use an allowed value.

#### INVALID_FIELD_TYPE

**ERROR** · not suppressible · PDL-003

Message: Expected `{expected}`, found `{actual}`.

Fix: Change the value to `{expected}`.

#### INVALID_IDENTIFIER

**ERROR** · not suppressible · PDL-005, S06-DR-009

Message: "`{value}`" is not a valid identifier.

Fix: Use an ASCII camelCase ID that starts with a lowercase letter (at most 64 characters).

#### INVALID_VERSIONED_REF

**ERROR** · not suppressible · CMP-002, S06-DR-011

Message: "`{value}`" is not a valid reference.

Fix: Write the reference as kind:key@x.y.z.

#### LIMIT_EXCEEDED

**ERROR** · not suppressible · S06-DR-012

Message: `{subject}` exceeds the limit of `{limit}`.

Fix: Reduce `{subject}` or split the procedure into subprocedures.

#### REQUIRED_FIELD_MISSING

**ERROR** · not suppressible · PDL-003

Message: Required field "`{field}`" is missing.

Fix: Add the "`{field}`" field.

#### SCHEMA_VERSION_MISSING

**ERROR** · not suppressible · PDL-001, S06-DR-006

Message: schemaVersion is required.

Fix: Add schemaVersion: "1.1".

#### SCHEMA_VERSION_UNSUPPORTED

**ERROR** · not suppressible · PDL-001, S06-DR-006

Message: schemaVersion "`{actual}`" is not supported; supported: `{supported}`.

Fix: Set schemaVersion: "1.1".

#### UNKNOWN_FIELD

**ERROR** · not suppressible · CMP-002, S06-DR-008

Message: Unknown field "`{field}`".

Fix: Rename it to a defined field or prefix it with "x-".

#### VALUE_OUT_OF_RANGE

**ERROR** · not suppressible · S06-DR-018

Message: `{value}` is outside the allowed range `{min}`–`{max}`.

Fix: Use a value from `{min}` to `{max}`.

### Stage RESOLVE

#### ACTION_UNRESOLVED

**ERROR** · not suppressible · CMP-002

Message: Action "`{ref}`" is not in the action catalog.

Fix: Choose a registered action.

#### IMPORT_INTEGRITY_DEFERRED

**INFO** · not suppressible · S06-DR-025

Message: Package `{package}`@`{version}` resolved to `{resolved}`; it is recorded at publication.

#### IMPORT_INTEGRITY_MISMATCH

**ERROR** · not suppressible · S06-DR-025

Message: Package `{package}`@`{version}` declares integrity `{declared}` but resolves to `{resolved}`.

Fix: Update the integrity or the package.

#### IMPORT_UNRESOLVED

**ERROR** · not suppressible · S06-DR-025

Message: Package `{package}`@`{version}` could not be resolved.

Fix: Register the package or fix the version.

#### OBLIGATION_UNDECLARED

**ERROR** · not suppressible · CDR-007

Message: Obligation "`{obligation}`" is not declared.

Fix: Declare "`{obligation}`" under obligations or fix the ID.

#### PROVENANCE_ANCHOR_UNKNOWN

**WARNING** · not suppressible · CMP-012, S06-DR-062

Message: Clause anchor "`{anchor}`" is not in the source anchor index.

Fix: Re-map the provenance to a current clause anchor.

#### PROVENANCE_SPAN_INVALID

**ERROR** · not suppressible · CMP-012, S06-DR-062

Message: Span `{start}`..`{end}` lies outside clause "`{anchor}`" (`{length}` characters).

Fix: Choose a span within the clause.

#### REFERENCE_AMBIGUOUS

**ERROR** · not suppressible · S06-DR-061

Message: "`{ref}`" resolves to different content from `{origins}`.

Fix: Remove one of the definitions of "`{ref}`".

#### REFERENCE_UNRESOLVED

**ERROR** · not suppressible · CMP-002

Message: "`{ref}`" could not be resolved.

Fix: Fix the reference or import the package that defines it.

### Stage TYPECHECK

#### BINDING_TYPE_MISMATCH

**ERROR** · not suppressible · CMP-005

Message: "`{name}`" expects `{expected}` but the expression is `{actual}`.

Fix: Convert the value or bind a `{expected}` source.

#### CONTEXT_FACT_TYPE_INCOMPATIBLE

**ERROR** · not suppressible · CDR-019

Message: Fact `{fact}` is declared as `{declared}`; `{schema}` has `{expected}`.

Fix: Align the declaration with the fact schema `{schema}`.

#### ENUM_LITERAL_INVALID

**ERROR** · not suppressible · CMP-002, S06-DR-036

Message: "`{value}`" is not one of `{allowed}`.

Fix: Use one of `{allowed}`.

#### EXPR_LIMIT_EXCEEDED

**ERROR** · not suppressible · S06-DR-027

Message: The expression exceeds the `{limit}` limit of `{max}`.

Fix: Simplify the expression or split it.

#### EXPR_NOT_BOOLEAN

**ERROR** · not suppressible · CMP-005, S06-DR-036

Message: A condition must be boolean; this expression is `{actual}`.

Fix: Add a comparison.

#### EXPR_SYNTAX_ERROR

**ERROR** · not suppressible · PDL-004, S06-DR-026

Message: Expression syntax error: `{detail}`

Fix: Fix the expression at the marked position.

#### EXPR_UNKNOWN_FUNCTION

**ERROR** · not suppressible · CMP-002, S06-DR-026

Message: "`{name}`" is not a builtin function.

Fix: Use a builtin function.

#### EXPR_UNKNOWN_IDENTIFIER

**ERROR** · not suppressible · CMP-002, S06-DR-035

Message: "`{name}`" is not declared.

Fix: Use a declared name.

#### MISSING_REQUIRED_BINDING

**ERROR** · not suppressible · CMP-005

Message: Node "`{node}`" does not bind the required input "`{parameter}`" of `{action}`.

Fix: Bind "`{parameter}`" in the inputs of "`{node}`".

#### NULL_COMPARISON_FORBIDDEN

**ERROR** · not suppressible · CDR-005, S06-DR-030

Message: Comparing with null is not allowed.

Fix: Write "is null" or "is not null".

#### POSSIBLE_DIVISION_BY_ZERO

**WARNING** · suppressible · S06-DR-031

Message: The divisor may be zero.

Fix: Guard the divisor.

#### REGEX_INVALID

**ERROR** · not suppressible · PDL-004, S06-DR-028

Message: Unsupported or invalid pattern: `{detail}`

Fix: Use the supported regex subset.

#### RESERVED_IDENTIFIER

**ERROR** · not suppressible · PDL-004, S06-DR-034

Message: "`{name}`" is reserved and cannot be used in an expression.

Fix: Rename "`{name}`".

#### RULE_INPUT_DECLARATION_MISMATCH

**ERROR** · not suppressible · CDR-007

Message: Rule "`{rule}`" lists inputs that differ from the facts it reads (`{inferred}`).

Fix: Replace the inputs of "`{rule}`" with the facts it reads.

#### TYPE_MISMATCH

**ERROR** · not suppressible · CMP-005

Message: Expected `{expected}`, found `{actual}`.

Fix: Change the operand to `{expected}`.

#### UNDECLARED_CONTEXT_FACT

**ERROR** · not suppressible · CDR-019, S06-DR-035

Message: Context fact field "`{path}`" is not declared in contextFacts.

Fix: Declare "`{path}`" in contextFacts.

#### UNSAFE_UNKNOWN_COERCION

**ERROR** · not suppressible · CDR-005, S06-DR-030

Message: coalesce() would turn the unknown context fact "`{path}`" into a default value.

Fix: Handle the unknown explicitly (a route or onUnknown).

### Stage GRAPH

#### ANALYSIS_SKIPPED

**INFO** · not suppressible · S06-DR-050

Message: The `{analysis}` analysis was skipped: `{reason}`.

#### APPROVAL_OUTCOME_UNHANDLED

**ERROR** · not suppressible · HUM-003

Message: Approval "`{node}`" has no transition for `{outcome}`.

Fix: Add a transition from "`{node}`" with "on: `{outcome}`".

#### CYCLE_WITHOUT_LOOP_POLICY

**ERROR** · not suppressible · CMP-009, S06-DR-020

Message: Transition "`{edge}`" closes a cycle through `{nodes}`.

Fix: Remove the back-edge "`{edge}`"; loop policies are not available in this release.

#### DANGLING_EDGE

**ERROR** · not suppressible · CMP-004

Message: Transition "`{edge}`" refers to unknown node "`{node}`".

Fix: Fix "from" or "to" of "`{edge}`".

#### DEAD_END_NODE

**ERROR** · not suppressible · CMP-004

Message: Node "`{node}`" is not an end node and has no outgoing transitions.

Fix: Add a transition from "`{node}`" or make it an end node.

#### DECISION_ANALYSIS_INCONCLUSIVE

**WARNING** · suppressible · CMP-006, S06-DR-039

Message: Decision "`{node}`" could not be checked exhaustively (`{analysis}`).

Fix: Keep a default branch so every case is handled.

#### DECISION_BRANCH_SHADOWED

**WARNING** · suppressible · CMP-006, S06-DR-039

Message: Branch "`{edge}`" of decision "`{node}`" is never the first to match.

Fix: Reorder or remove the branch.

#### DECISION_INCOMPLETE

**ERROR** · not suppressible · CMP-006, S06-DR-039

Message: No branch of decision "`{node}`" matches when `{counterExample}`.

Fix: Add a default branch.

#### DECISION_OVERLAP

**ERROR** · not suppressible · CMP-006, S06-DR-039

Message: Exclusive decision "`{node}`" matches `{branches}` at once when `{counterExample}`.

Fix: Tighten a guard or use evaluation: first_match.

#### ENTRY_HAS_INCOMING

**ERROR** · not suppressible · CMP-004

Message: Start node "`{id}`" has an incoming transition "`{edge}`".

Fix: Remove the transitions into "`{id}`".

#### ENTRY_MISSING

**ERROR** · not suppressible · CMP-004

Message: The procedure has no start node.

Fix: Add exactly one start node.

#### ENTRY_MULTIPLE

**ERROR** · not suppressible · CMP-004

Message: Start node "`{id}`" is one of `{count}` start nodes.

Fix: Keep exactly one start node.

#### INVALID_TRANSITION

**ERROR** · not suppressible · CMP-004

Message: Transition "`{id}`" is invalid: `{reason}`

Fix: Fix the "on", "when" or "default" of transition "`{id}`".

#### NODE_OUTPUT_NOT_DOMINATING

**ERROR** · not suppressible · CMP-005, S06-DR-038

Message: The output of node "`{node}`" is read at "`{at}`", which some path reaches without passing "`{node}`".

Fix: Read the output only after "`{node}`" on every path.

#### NODE_UNREACHABLE

**ERROR** · not suppressible · CMP-004

Message: Node "`{node}`" cannot be reached from the start node.

Fix: Connect "`{node}`" from a reachable node or delete it.

#### NO_PATH_TO_TERMINAL

**ERROR** · not suppressible · CMP-004

Message: No path from node "`{node}`" reaches an end node.

Fix: Add an exit from the region containing "`{node}`".

#### OUTCOME_UNHANDLED

**ERROR** · not suppressible · CMP-004

Message: Outcome `{outcome}` of node "`{node}`" has no transition.

Fix: Add a transition from "`{node}`" with "on: `{outcome}`".

#### ROUTE_NEVER_PRODUCED

**WARNING** · suppressible · CDR-007

Message: Transition "`{edge}`" handles route `{route}`, which no valuation produces.

Fix: Remove the transition or add a rule that produces `{route}`.

#### ROUTE_UNHANDLED

**ERROR** · not suppressible · CDR-007

Message: The rules can produce route `{route}`, but "`{node}`" has no ROUTE:`{route}` transition.

Fix: Add a ROUTE:`{route}` transition from "`{node}`".

#### TERMINAL_MISSING

**ERROR** · not suppressible · CMP-004

Message: The procedure has no end node with outcome success.

Fix: Add an end node with "outcome: success".

#### VARIABLE_POSSIBLY_UNASSIGNED

**ERROR** · not suppressible · CMP-005, S06-DR-038

Message: Variable "`{variable}`" may be unassigned when read at "`{at}`".

Fix: Give "`{variable}`" an initial value or assign it on every path before "`{at}`".

### Stage POLICY

#### CONDITIONAL_EVIDENCE_MISMATCH

**ERROR** · not suppressible · CDR-010, S06-DR-048

Message: Node "`{node}`" always requires `{contract}`, but obligation "`{obligation}`" is conditional and some paths reach the node without activating it.

Fix: Set "requiredWhen: {obligation: `{obligation}`}" on the requirement.

#### EVIDENCE_UNSATISFIABLE

**ERROR** · not suppressible · CMP-008, S06-DR-041

Message: Evidence `{contract}` on node "`{node}`" cannot be satisfied: `{reason}`.

Fix: Move the requirement to a task or evidence node, or declare a verifier for the contract.

#### OBLIGATION_LIFECYCLE_INVALID

**ERROR** · not suppressible · QLF-013

Message: Qualification-condition obligation "`{obligation}`" lacks `{missing}`.

Fix: Add `{missing}` to obligation "`{obligation}`".

#### OBLIGATION_NEVER_ACTIVATED

**WARNING** · suppressible · CDR-007

Message: Obligation "`{obligation}`" is activated by rule, but no rule outcome activates it.

Fix: List "`{obligation}`" in the activate list of a rule, or remove it.

#### OBLIGATION_UNSATISFIABLE

**ERROR** · not suppressible · CDR-019, S06-DR-047

Message: Obligation "`{obligation}`" cannot be satisfied by node "`{node}`": `{reason}`.

Fix: Make "`{node}`" reachable from every activation point and able to satisfy the obligation.

#### ROUTE_CLASS_UNDECLARED

**ERROR** · not suppressible · CDR-007, S06-DR-044

Message: Route `{route}` has no route class.

Fix: Declare `{route}` as proceed, review or hold in decisionRules.routeClasses.

#### ROUTE_CLASS_VIOLATION

**ERROR** · not suppressible · CDR-005, S06-DR-044

Message: Route `{route}` is a `{routeClass}` route, so it cannot permit dispositions.

Fix: Empty permittedDispositions where the route is `{route}`.

#### SUCCESS_PATH_SKIPS_OBLIGATION

**ERROR** · not suppressible · CDR-019, S06-DR-047

Message: The path `{path}` reaches a success end without satisfying obligation "`{obligation}`" at "`{node}`".

Fix: Route that path through "`{node}`".

#### UNSAFE_WAIVER_NON_WAIVABLE

**ERROR** · not suppressible · CMP-010

Message: Exception "`{exception}`" permits waiving obligation "`{obligation}`", which is not waivable.

Fix: Remove "`{obligation}`" from the waiver of "`{exception}`".

### Stage CONTEXT

#### CONTEXT_CONTRACT_UNUSED

**WARNING** · suppressible · CDR-001

Message: The context contract is pinned, but no expression reads a context fact.

Fix: Read the declared facts in a rule or guard, or remove the contract.

#### CONTEXT_FRESHNESS_UNSPECIFIED

**ERROR** · not suppressible · CDR-019, CDR-021

Message: Neither the context contract nor fact `{fact}` sets maxAgeSeconds for a required fact.

Fix: Set "maxAgeSeconds" on the contract or on fact `{fact}`.

#### CONTEXT_SOURCE_UNSUPPORTED

**ERROR** · not suppressible · CDR-019

Message: Fact `{fact}` relies on source "`{source}`", which the context contract does not permit (permitted: `{permitted}`).

Fix: Use a source the contract permits, or add "`{source}`" to the contract.

#### NEGATIVE_FACT_RULE_MISSING

**ERROR** · not suppressible · CDR-005

Message: The context contract lets an empty result count as clear or lacks the negative-fact rule.

Fix: Set "noResultsMeansClear: false" and "negativeFactRule: approved_coverage_and_source_verification".

#### REVALIDATION_CHECKPOINT_MISSING

**ERROR** · not suppressible · CDR-011

Message: Context is not revalidated at checkpoint `{checkpoint}`.

Fix: Add `{checkpoint}` to revalidationCheckpoints.

#### RULE_PROVENANCE_MISSING

**ERROR** · not suppressible · CDR-007

Message: Rule "`{rule}`" has neither provenance nor a rationale.

Fix: Add "provenance" or "rationale" to rule "`{rule}`".

#### UNKNOWN_OUTCOME_UNHANDLED

**ERROR** · not suppressible · CDR-007, S06-DR-045

Message: When `{counterExample}`, the rules select `{route}` although required context is unknown.

Fix: Route unknown context to a review or hold outcome without dispositions.

#### UNREACHABLE_UNKNOWN_PATH

**ERROR** · not suppressible · CDR-019, S06-DR-045

Message: Route `{route}` handles unknown context, but its path from "`{node}`" never ends.

Fix: Connect the ROUTE:`{route}` transition to a path that reaches an end node.
