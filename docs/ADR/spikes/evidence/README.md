# Spike evidence

This folder holds the redacted evidence that spike reports link from their Questions table and
Findings. A spike report states an outcome; the file here is what lets a reviewer check it.

## Layout

One subfolder per spike, created with its first evidence file:

| Folder    | Report                                                                                   |
| --------- | ---------------------------------------------------------------------------------------- |
| `SPK-01/` | [SPK-01 — Forge Remote](../SPK-01-forge-remote.md)                                       |
| `SPK-02/` | [SPK-02 — Teamwork Graph](../SPK-02-teamwork-graph.md)                                   |
| `SPK-03/` | [SPK-03 — Jira and Confluence APIs and events](../SPK-03-jira-confluence-apis-events.md) |
| `SPK-04/` | [SPK-04 — Graphile Worker](../SPK-04-graphile-worker.md)                                 |
| `SPK-05/` | [SPK-05 — Rovo agent, actions and MCP](../SPK-05-rovo-mcp.md)                            |
| `SPK-06/` | [SPK-06 — AI provider structured extraction](../SPK-06-ai-provider.md)                   |

Raw captures, before redaction, go in a `raw/` folder inside the spike folder (for example
`SPK-01/raw/`). Git ignores `docs/ADR/spikes/evidence/**/raw/`, so raw captures stay on the
operator's machine and are deleted once the redacted copy is committed.

## File names

`<YYYYMMDD>-<qNN>-<desc>.<ext>`

- `YYYYMMDD` is the capture date in Pacific Time.
- `qNN` is the question number in the report, lowercase, two digits (`q04`). Use `q00` for
  environment and general captures that support several questions, such as CLI versions or site
  configuration.
- `desc` is a short kebab-case description (`fit-claims`, `forge-lint-without-app-rovo`).
- `ext` is the real format: `md`, `txt`, `json`, `yaml`, `csv`, `png` or `jpg`. Save log output as
  `.txt`: the repository ignores `*.log` files.

Examples: `20261210-q04-fit-claims.json`, `20261211-q07-runner-stop-timeline.txt`,
`20261212-q00-environment.md`.

Link evidence from the report with a relative path such as
`[q04 FIT claims](evidence/SPK-01/20261210-q04-fit-claims.json)`. Never edit evidence after it is
cited; capture a new file with a new date instead.

## Redaction rules

Every file is redacted before it is committed, and the report's Redaction checklist is ticked in the
same PR.

- Never commit Forge Invocation Tokens, user or system tokens, API keys, `Authorization` or
  `x-api-key` headers, passwords, connection strings with credentials or secret-manager ARNs. If a
  token is needed to answer a question, record only its JOSE header and claim names, with values
  redacted at source.
- Replace Atlassian accountIds with estate placeholders (`<accountId:U01>`) or salted hashes.
- Remove email addresses and real personal names; refer to test users by estate key (U01–U14).
- Truncate cloud IDs, installation IDs, ARIs, invocation and request IDs, cloud account IDs and task
  ARNs to their first 8 characters followed by `…`.
- Blur screenshots for tokens, accountIds, emails, avatars and site URLs.
- Store only spike-created or synthetic content (probe issues and pages, Northstar SOP v1.0, S07
  fixtures). No tenant or customer data.
- Keep files small and text-based where possible. Prefer an excerpt with a note on what was cut over
  a full dump.

## Formatting

Prettier skips this folder (`.prettierignore`) so captured output stays byte-for-byte as recorded,
apart from redaction.
