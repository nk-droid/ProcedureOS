<!--
PR title: Conventional Commit "type(scope): subject", subject 5-100 characters.
Types: feat, fix, perf, refactor, test, docs, build, ci, chore, revert. Scope: spec (s05) or package (kernel).
Example title: feat(kernel): add outbox publisher. Rules: CONTRIBUTING.md.
-->

## Summary

<!-- What changes and why, in a few sentences. Name the task. -->

## References

<!--
feat, fix and perf PRs need at least one task ID (Txx-nnn) and at least one requirement ID
(SRS ID such as AUD-001, NFR-SEC-002, INV-01, ACC-012, D-14, IF-02, or Sxx-DR-nnn / Sxx-AC-nnn)
on the line below, separated by commas or spaces.
Example: Refs: T02-014, S02-DR-085, AUD-001
-->

Refs:

## Claims touched

<!-- User-facing or submission claims this PR adds, changes or supports (README, demo script, claim register), with their scope and limitations. Write "None" if there are none. -->

## Evidence label

<!-- Tick every label that applies to the results and artifacts in this PR. -->

- [ ] LIVE: real Atlassian site and deployed control plane, no fake adapter
- [ ] OFFLINE_FIXTURE: fakes or fixtures
- [ ] SYNTHETIC: generated data

## Verification

<!-- Commands run and their results. For LIVE results: site key (for example DEV-1) and a link to redacted evidence. -->

## Definition of Done (SRS §24)

<!-- A feature is complete when every applicable item holds. Leave items that do not apply unticked and list them below with a reason. -->

- [ ] 1. The requirement is represented by a stable identifier and implementation ticket.
- [ ] 2. The domain behavior is implemented in the authoritative service layer.
- [ ] 3. Authorization and tenant scoping are enforced server-side.
- [ ] 4. Input/output contracts are typed and validated.
- [ ] 5. Success, failure, partial-data and permission-denied states are handled.
- [ ] 6. Important state changes are auditable.
- [ ] 7. Unit and relevant integration tests pass.
- [ ] 8. The UI exposes correct loading, error and empty states.
- [ ] 9. Observability exists for background or external operations.
- [ ] 10. Documentation is updated.
- [ ] 11. The feature works in a freshly installed environment.
- [ ] 12. The demo and written submission do not claim behavior that is not implemented.
- [ ] 13. A context-dependent requirement has an acceptance test showing which fact changes which obligation, plus the required unknown-context behavior.
- [ ] 14. A manufacturing decision includes explicit qualification scope and an accurate authority boundary.
- [ ] 15. A material change identifies affected work, evidence compatibility and the authorized disposition without altering completed history.
- [ ] 16. User-facing claims and demonstration assets retain evidence labels, scope and limitations; any quantitative improvement is supported by a reproducible observation.
- [ ] 17. Customer-facing authoring and execution tasks have an observed task evaluation or a recorded validation gap; the absence of access to participants is not disguised as successful testing.
- [ ] 18. Restricted qualification is represented and enforced distinctly from unrestricted qualification, including external adapter fidelity.
- [ ] 19. The reference PDL package, source mappings, forms, evidence contracts and evaluator bindings are complete, resolve by version and pass the corresponding fixtures.
- [ ] 20. The requirement is linked to an acceptance scenario and release evidence in the traceability register.

Not applicable:

<!-- Item numbers and the reason each one does not apply to this change. -->

## Task status

<!--
Tick the box below only when the task's acceptance criteria pass in CI (and live, for integration
tasks), documentation is updated and the checklist above is complete. From 16 Dec 2026, ci / pr-refs
fails if a task named on the Refs line still has OPEN verify flags in its tasks.md section.
-->

- [ ] DONE
