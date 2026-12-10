# Platform-constraint verification record (§2.4)

This record maps each of the eight platform constraints in SRS §2.4 to the spike that verifies it,
the specs it affects, the evidence required and its current status. Its structure follows S01 design
§5.5. It is compiled by task T01-033 (workstream PM) from the SPK-01, SPK-02, SPK-03 and SPK-05
reports, with inputs coordinated through PRG-003, and must be complete by **2026-12-13**
(S01-AC-022). It is reviewed at PRG-012.

**No spike has run yet.** Every status below is `OPEN`.

| #    | §2.4 constraint                                                                                   | Verifying spike                                                                            | Affected specs | Evidence required                        | Status |
| ---- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | -------------- | ---------------------------------------- | ------ |
| PC-1 | Teamwork Graph Preview; curated/persisted queries only; object scopes; omission on missing scopes | [SPK-02](SPK-02-teamwork-graph.md)                                                         | S05, S16, S23  | Query registry entry; omission test      | OPEN   |
| PC-2 | `requestTeamworkGraph` runs as current user; not callable as app                                  | [SPK-02](SPK-02-teamwork-graph.md)                                                         | S05, S17       | Frontend probe                           | OPEN   |
| PC-3 | Graph connector types/relationships/SDK limits                                                    | [SPK-02](SPK-02-teamwork-graph.md) (R3 addendum)                                           | S15            | Connector reference review               | OPEN   |
| PC-4 | `rovo:mcp` Preview; `app.rovo` metadata; enforcement 5 Jan 2027; skill-name length                | [SPK-05](SPK-05-rovo-mcp.md)                                                               | S16            | Manifest lint + install                  | OPEN   |
| PC-5 | Trigger delay up to 3 min; asynchronous delivery                                                  | [SPK-03](SPK-03-jira-confluence-apis-events.md)                                            | S04, S14, S15  | Measured delays on DEV-1                 | OPEN   |
| PC-6 | Async event limits (count/payload/rate/retry/cycles)                                              | [SPK-03](SPK-03-jira-confluence-apis-events.md) + [SPK-01](SPK-01-forge-remote.md) Q03/Q09 | S02, S15       | Limits table with doc links              | OPEN   |
| PC-7 | Forge storage limits/backoff                                                                      | [SPK-01](SPK-01-forge-remote.md) (note: authoritative state is not in Forge storage)       | S15            | Usage inventory (expected: none/minimal) | OPEN   |
| PC-8 | Least-privilege permissions/scopes                                                                | [SPK-01](SPK-01-forge-remote.md) Q14 + [SPK-03](SPK-03-jira-confluence-apis-events.md)     | S15            | Scope table with justification           | OPEN   |

## Spike owners and due dates

| Spike  | Owner          | Due        | Constraints                                  |
| ------ | -------------- | ---------- | -------------------------------------------- |
| SPK-01 | S01            | 2026-12-11 | PC-6 (with SPK-03), PC-7, PC-8 (with SPK-03) |
| SPK-02 | S05            | 2026-12-12 | PC-1, PC-2, PC-3 (R3 addendum)               |
| SPK-03 | S15 (with S04) | 2026-12-11 | PC-5, PC-6, PC-8                             |
| SPK-05 | S16            | 2026-12-13 | PC-4                                         |

## Status values

- `OPEN`: the verifying spike has not yet produced an outcome for this constraint.
- `CONFIRMED`: the spike evidence matches the constraint as stated.
- `PARTIAL`: confirmed with limits, or only for some surfaces; the row's evidence says which.
- `CONTRADICTED`: the platform behaves differently. The compiler of this record flags it to the PM
  for triage the same day (T01-033 step 2), and the affected specs are notified through PRG-CC.

A constraint verified by two spikes takes the weaker of their outcomes. When a spike is late, its
row keeps its owner and due date and is never removed (T01-033 edge case). When a status changes,
add the evidence link (report question and evidence file) in the same PR.
