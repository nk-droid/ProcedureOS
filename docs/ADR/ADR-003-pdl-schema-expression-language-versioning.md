---
id: ADR-003
title: PDL schema, expression language, versioning
status: Proposed
owner: S06
deciders: [architecture-owner, S06, S07, S10]
ratifyBy: 2026-12-12
date: 2026-12-10
decisions: [D-06, D-08, D-15, D-23]
spikes: [SPK-01, SPK-06]
---

# ADR-003 — PDL schema, expression language, versioning

`Proposed` stub created by S01 (T01-015). S06 completes it from the draft decision content in
`plans/specs/06-pdl-compiler/design.md` §10 ("ADR-003") and ratifies it through `README.md` (task
T06-001). The AI provider addendum (D-15) is owned by S07 and ratified separately (see Addenda).

## Context

PDL must be human-authored, AI-extractable, statically analyzable and deterministic across server
and browser, and it must never execute code (PDL-004, CMP-014, NFR-SEC-006). D-06 proposes YAML
authoring with JSON canonical serialization, Zod schemas in `packages/pdl` as the source of truth
(generating JSON Schema 2020-12), and a constrained expression language with a hand-written Pratt
parser and typed evaluator. D-08 fixes SHA-256 over RFC 8785 canonical JSON (`sha256:<hex>`) with
HMAC-SHA256 signing of release artifacts, and D-23 fixes `decimal.js` semantics with string
transport.

## Decision drivers

Requirements in scope (T06-001): PDL-001, PDL-004, CMP-014, NFR-SEC-006. S06 ranks the drivers in
the ratification PR.

## Options considered

| Option                                            | Description | Assessment                                                                                                          |
| ------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------- |
| A. YAML 1.2 authoring + JSON input + JCS hashing  | DD-01       | Draft: proposed; JSON-only and TOML rejected (author readability)                                                   |
| B. Custom Pratt parser + tree-walking interpreter | DD-03       | Draft: proposed; CEL, JSONLogic and sandboxed JS rejected (unknown semantics, readability, PDL-004 and CSP posture) |
| C. Bounded valuation enumeration for completeness | DD-06       | Draft: proposed; z3-wasm / SMT rejected (bundle size, Custom UI CSP/WASM risk [VERIFY: SPK-01], determinism)        |
| D. HMAC-SHA256 artifact signatures                | DD-08       | Draft: proposed; asymmetric signatures deferred                                                                     |

## Decision

To be ratified by 2026-12-12 by S06.

## Consequences

To be completed at ratification.

## Compliance checks

To be completed at ratification. Candidate checks from the draft: shared conformance vectors in
`packages/pdl/test-vectors` bind the S06 and S10 evaluators; no-eval bundle scan.

## Revisit triggers

To be completed at ratification.

## Evidence

- Required for the DD-06 rationale: SPK-01 Q08 (Custom UI CSP for WebAssembly) in
  `spikes/SPK-01-forge-remote.md` (currently `OPEN`).
- Required for the addendum: `spikes/SPK-06-ai-provider.md` (currently `PLANNED`, all `OPEN`).

## Addenda

### AI provider addendum (D-15) — Proposed

- Owner S07; ratify by 2026-12-13 (D-15 row in S00 architecture.md §4); task T07-001.
- Draft content: `plans/specs/07-ai-extraction/design.md` §10 ("ADR-003 addendum — AI provider").
- Scope: the `AiProvider` port and the default Anthropic adapter; the Forge-hosted LLM option is
  evaluated in SPK-06 [VERIFY: SPK-06].
- May add `x-pos-extraction` markers under the reserved `x-pos-` prefix without a schema change.
- Status: to be ratified by 2026-12-13 by S07.
