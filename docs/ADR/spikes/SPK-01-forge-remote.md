---
id: SPK-01
title: Forge Remote
owner: S01
status: IN_PROGRESS # PLANNED | IN_PROGRESS | COMPLETE
timebox: 1.5d
start: 2026-12-10
due: 2026-12-11
decisions: [D-01, D-10, D-14, D-16]
adrs: [ADR-001, ADR-003, ADR-006, ADR-008, ADR-009, ADR-010]
consumers: [S02, S03, S12, S15, S16, S17, S22, S23]
---

# SPK-01 — Forge Remote

## Summary

| Outcome      | Count |
| ------------ | ----- |
| OPEN         | 9     |
| CONFIRMED    | 0     |
| CONTRADICTED | 0     |
| PARTIAL      | 5     |
| UNRESOLVED   | 0     |

SPK-01 verifies how Forge and the remote control plane trust each other: which modules and functions
can call the remote, what the Forge Invocation Token (FIT) contains, whether user and system tokens
reach the remote, how multi-product installs appear, and the platform limits that ADR-001 relies on.
Questions come from `plans/specs/01-foundation-devex/design.md` §5.4 (task T01-018).

**First live run on 2026-12-10 (PT):** a `jira:globalPage` Custom UI page reached a local control
plane through an HTTPS tunnel, and the control plane verified real FITs (three `200` responses).
Q01, Q04, Q05, Q08 and Q14 are `PARTIAL` from that run; the other questions are still `OPEN`.
ADR-001 stays `Proposed` until this report is complete.

Contributed sections: S15 adds "remote tokens & FIT claims (S15)" (T15-001) under Q04 and Q06; S16
adds "Rovo/MCP FIT claims" (T16-001) under Q02.

**Follow-ups:**

- Interim claim-path notes due 2026-12-10 14:00 PT (T01-018); not yet posted.
- Final report due 2026-12-11 18:00 PT; S01-AC-021 requires an outcome, evidence links and
  CLI/runtime versions for every question. Reviewers: S02, S03, S15 leads.
- Feed PC-6, PC-7 and PC-8 in `platform-constraints.md` by 2026-12-13 (T01-033).

## Environment

| Item                     | Value                                                                      |
| ------------------------ | -------------------------------------------------------------------------- |
| Run dates                | 2026-12-10 14:43–14:56 PT (first live run)                                 |
| Sites                    | Forge CLI demo site standing in for DEV-1; DEV-2 and Q13 site not yet used |
| Forge environment        | `development` (Q13 uses `production` through the distribution link)        |
| Forge CLI version        | 16.1.0                                                                     |
| Forge packages           | @forge/bridge 7.5.0, @forge/api 8.6.0, @forge/resolver 2.0.2               |
| Forge runtime identifier | `nodejs22.x` (accepted by lint and deploy)                                 |
| Local Node               | 22.24.0 (`.nvmrc`, DL-002)                                                 |
| Control plane            | Local process at commit 007ee45 behind an ngrok HTTPS tunnel (not DL-001)  |
| Operator                 | S01, workstream A                                                          |

## Questions

<!-- prettier-ignore -->
| Q | Question | Method | Outcome | Evidence | Decision impact |
| --- | --- | --- | --- | --- | --- |
| Q01 | Which modules support Custom UI remote invocation (`jira:globalPage`, `jira:projectPage`, `jira:issuePanel`, `confluence:macro`, admin page), and what is the bridge API shape? | Deploy probe modules on DEV-1; call the remote from each | PARTIAL | [q00](evidence/SPK-01/20261210-q00-live-round-trip.json) | D-10; S15 and S17 surfaces |
| Q02 | Can Forge functions (resolvers, triggers, scheduled triggers, lifecycle, Rovo actions) call the remote with a FIT, and with what API shape? | Probe functions | OPEN | — | S00 §7.2; S15; S16 |
| Q03 | Can product and lifecycle events be routed directly to remote endpoints, or must a function relay them? | Manifest probe | OPEN | — | S02 event ingress; S15 |
| Q04 | FIT format: `alg`, `kid`, issuer, audience, expiry/TTL, `jti`, claim paths for installation, app, environment (id/type), cloudId/site, principal accountId, module key, license | Decode real tokens (redacted in this report) | PARTIAL | [q00](evidence/SPK-01/20261210-q00-live-round-trip.json) | S02-DR-001 to S02-DR-007; D-14 |
| Q05 | JWKS URL, key rotation cadence and cache headers | Fetch the JWKS and headers over 24 h | PARTIAL | [q00](evidence/SPK-01/20261210-q00-live-round-trip.json) | S02 JWKS cache policy |
| Q06 | User/system token forwarding to the remote: headers, TTL, scopes, availability per invocation type | Enable token forwarding on the probe remote | PARTIAL | [q06](evidence/SPK-01/20261211-q06-token-forwarding-headers.json) | D-10 transport (b); ADR-008 |
| Q07 | Jira and Confluence installed on the same site: installation IDs, cloudId equality, lifecycle events per product | Install in both products | OPEN | — | D-14; ADR-010 |
| Q08 | Current Forge runtime identifier and Node version; Custom UI CSP constraints (inline styles, workers, wasm) and bundle limits | Documentation + probe | PARTIAL | [q00](evidence/SPK-01/20261210-q00-live-round-trip.json) | D-16 (CodeMirror, elkjs worker); S17 |
| Q09 | Remote invocation timeout and request/response size limits; HTTP status propagation to the UI | Probe with delays and payload sizes | OPEN | — | S02 size limits; S01 OQ-08, OQ-09 |
| Q10 | Environment-specific remote base URLs | Manifest probe | OPEN | — | S01-DR-038 |
| Q11 | Non-interactive CI authentication for `forge deploy`, `forge lint` and `forge install` | CI dry run | OPEN | — | S01 deploy pipeline (OQ-07) |
| Q12 | Developer-site limits: products, user count, Rovo enablement | Site administration + documentation | OPEN | — | S01-DR-041, S01-DR-042 (with SPK-05) |
| Q13 | Distribution / install-link flow for the production environment on a fresh site | Probe on a throwaway site | OPEN | — | Gate A; S23 |
| Q14 | Egress / remote declaration syntax and admin consent screen text | Install screens | PARTIAL | [q00](evidence/SPK-01/20261210-q00-live-round-trip.json) | NFR-SEC-002 (S15) |

## Findings

### Q01 — Custom UI remote invocation per module

- **Observation:** `jira:globalPage` calls the remote with `invokeRemote({ path, method, headers,
body })` from `@forge/bridge` 7.5.0; the call names no remote. It works only when the module's
  `resolver.endpoint` points at a `modules.endpoint` entry whose `remote` is the remote key, and the
  remote declares `operations: [compute]`; with `resolver.function` the page has no route to the
  remote. Three requests returned `200` after the environment was allow-listed. Other modules were
  not probed.
- **Evidence:** [q00](evidence/SPK-01/20261210-q00-live-round-trip.json) (Q01)
- **Consequence:** Confirmed: the global page calls the control plane directly (S01-DR-044) and
  S15/S17 reuse the pattern. Contradicted for a surface: that surface uses the resolver fallback
  (`apps/forge/src/resolvers/system.ts`) and ADR-001 is amended (T01-016 edge case).

### Q02 — Forge functions calling the remote

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** Decides whether S00 §7.2 function-originated calls, S15 triggers and scheduled
  triggers, and S16 Rovo actions reach the control plane with a FIT, or must use the Forge-function
  transport (a). S16's "Rovo/MCP FIT claims" section lands here.

### Q03 — Event delivery to remote endpoints

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** Fixes the S02 event-ingress shape (`POST /v1/events/forge/{eventKind}`) and
  whether S15 triggers relay events through a function. Feeds PC-6.

### Q04 — FIT format and claim paths

- **Observation:** Real FITs passed every verifier check with the current claim adapter: algorithm
  `RS256`, a `kid` header, issuer `forge/invocation-token`, audience equal to the app ARI, and the
  claim paths `app.installationId`, `app.id` (the app ARI), `app.environment.type`,
  `app.environment.id`, `context.cloudId`, `iat` and `exp`, with `exp − iat` ≤ 3600 s. The
  environment ID is a full ARI, `ari:cloud:ecosystem::environment/<app uuid>/<environment uuid>`,
  not the bare UUID in the Jira page URL. Tokens were not decoded or stored, so `jti`, the principal
  format, module claims, license and the exact TTL are still unobserved.
- **Evidence:** [q00](evidence/SPK-01/20261210-q00-live-round-trip.json) (Q04)
- **Consequence:** Fills `apps/control-plane/src/kernel/fit/claim-paths.ts` and the algorithm
  allow-list (S01-DR-045); S02 hardens the verifier from these claims and D-14 tenant derivation
  depends on them. S15's "remote tokens & FIT claims (S15)" section (extension context such as issue
  and content IDs) lands here.

### Q05 — JWKS URL, rotation and caching

- **Observation:** The default JWKS URL serves 5 RSA keys (`alg` RS256, `use` sig) with `kid`
  values of the form `forge/invocation-token/wf-<uuid>`, through CloudFront with
  `Cache-Control: max-age=3600, s-maxage=3600, stale-while-revalidate=86400` and an `ETag`. When the
  control plane could not reach the JWKS host (a local DNS fault), it answered `503` with
  `FIT_JWKS_UNAVAILABLE` as designed. Rotation cadence needs the 24 h watch.
- **Evidence:** [q00](evidence/SPK-01/20261210-q00-live-round-trip.json) (Q05)
- **Consequence:** Sets the S02 JWKS cache policy (cache by `kid`, refresh behavior) and the
  `FIT_JWKS_UNAVAILABLE` handling.

### Q06 — User/system token forwarding

- **Observation:** From `jira:globalPage` Custom UI, with `appSystemToken` and `appUserToken`
  enabled on the endpoint, every remote call carries `x-forge-oauth-system` and
  `x-forge-oauth-user` beside the FIT in `authorization`; with only `appSystemToken` enabled the user
  header is absent. The forwarded user token served a Jira call as the user (the SPK-03 Q07 admin
  check). Token TTL and format, and forwarding for functions, triggers, scheduled triggers and other
  modules, are still unobserved.
- **Evidence:** [q06](evidence/SPK-01/20261211-q06-token-forwarding-headers.json)
- **Consequence:** Decides whether D-10 transport (b) exists for each invocation type (ADR-008) and
  answers S15 Q-1 (system token for scheduled triggers). Absent: S15 uses the Forge-function
  dispatch fallback (risk R-15-01).

### Q07 — Jira + Confluence installation contexts

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** Confirms or amends D-14 (one tenant per cloudId × environment with several
  installation contexts) in ADR-010. If DEV-1 lacks Confluence, run on DEV-2 (T01-018 edge case).

### Q08 — Runtime identifier, CSP and bundle limits

- **Observation:** `nodejs22.x` is accepted by `forge lint` and `forge deploy` (CLI 16.1.0). Forge
  serves the Custom UI page with its own `global-bridge.js` and `iframeResizer.contentWindow.min.js`
  inserted before the app's module script, which loads. The served CSP allows scripts only from
  `'self'` and Forge/Atlassian origins (no `'unsafe-inline'`, `'unsafe-eval'` or
  `'wasm-unsafe-eval'`), has no `'unsafe-inline'` for styles and no `worker-src`, and the frame
  sandbox includes `allow-same-origin allow-scripts`. Workers, WebAssembly and bundle limits were not
  exercised.
- **Evidence:** [q00](evidence/SPK-01/20261210-q00-live-round-trip.json) (Q08)
- **Consequence:** Pins the manifest `runtime` value and records Forge runtime/CLI versions
  (S01-DR-002). Confirms the D-16 frontend addendum (CodeMirror, `elkjs` worker) and the S06 DD-06
  rationale (WebAssembly in Custom UI). Bundle limits constrain S17.

### Q09 — Timeouts, size limits and status propagation

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** Sets S02 request/response size limits; answers S01 OQ-08 (status propagation; the
  envelope `ok` flag stays authoritative) and OQ-09. Informs the S07 asynchronous extraction design
  and the S12 upload path. Feeds PC-6.

### Q10 — Environment-specific remote base URLs

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** Native per-environment configuration means no templating (DD-S01-07); otherwise
  `tools/forge-manifest` renders `manifest.yml` from a template at deploy time (S01-DR-038, OQ-04).

### Q11 — Non-interactive CI authentication

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** Decides the CI credential model (bot account versus app contributor token,
  OQ-07), whether `ci / forge-lint` needs credentials (S01-DR-031) and steps 6–7 of
  `_deploy.reusable.yml`.

### Q12 — Developer-site limits

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** Confirms the DEV-1/DEV-2/STG estate (S01-DR-041) and whether the user-merge table
  in S01 design §5.6 applies (S01-DR-042). Rovo enablement is shared with SPK-05 Q14 (OQ-03).

### Q13 — Production install-link flow on a fresh site

- **Observation:** Not yet observed.
- **Evidence:** —
- **Consequence:** Defines the Gate A fresh-install procedure and the S23 judge install
  instructions.

### Q14 — Egress declarations and consent text

- **Observation:** `remotes[]` (`key`, `baseUrl`, `operations`), `modules.endpoint[]` and
  `permissions.external.fetch.backend[].remote` are accepted. Changing the remote base URL makes
  `forge deploy` stop at the lint approval `MAJOR_VERSION_RULE` ("Change due to data residency or
  egress modification"); after `--approve`, installations need `forge install --upgrade`, whose CLI
  prompt lists the new egress hosts. So a changed remote host forces a major version and re-consent
  (S22 Q1). The admin consent screen in the product UI was not captured.
- **Evidence:** [q00](evidence/SPK-01/20261210-q00-live-round-trip.json) (Q14)
- **Consequence:** Feeds the S15 scope explanation (NFR-SEC-002), PC-8, and S22 Q1 (whether changing
  a remote forces admin re-consent, which decides how hard the production hostname is pinned).

## Contradictions raised

None so far. The FIT claim adapter, issuer, audience, algorithm allow-list and JWKS URL defaults
matched the live tokens.

## Verify-register updates

Not yet. The register's SPK-01 entries stay `OPEN` until the final report sets each status from
the outcomes above.

## Redaction checklist

- [ ] No Forge Invocation Tokens, user/system tokens, API tokens or `Authorization` headers.
- [ ] Atlassian accountIds replaced by `<accountId:U01>`-style placeholders or salted hashes.
- [ ] No email addresses or real personal names; test users appear by estate key (U01–U14).
- [ ] Cloud IDs, installation IDs and app IDs truncated to the first 8 characters plus `…`.
- [ ] Screenshots blurred for tokens, accountIds, emails, avatars and site URLs.
- [ ] Decoded FIT claims show claim names and value shapes only, never raw token strings (Q04, Q06).
- [ ] Evidence files named `<YYYYMMDD>-<qNN>-<desc>.<ext>` under `evidence/SPK-01/`.

## How to run

Human prerequisites, in order:

1. An Atlassian account that can use the Atlassian developer console, acting for the team. The app
   must be owned by the team account, not a person (T01-010 edge case).
2. An Atlassian API token for that account, entered at `forge login`. Non-interactive login for CI
   is question Q11 [VERIFY: SPK-01].
3. Developer site DEV-1 with Jira and Confluence (JSM and Rovo if available) and site-admin rights
   for the operator. Product availability and user limits on developer sites are question Q12
   [VERIFY: SPK-01]. DEV-2 must exist for the Q07 fallback, plus a throwaway site for Q13.
4. Test users U01 (pos-admin) and U06 (pos-requester) on DEV-1 (S01 design §5.6, T01-026).
5. Forge CLI installed on the operator machine under Node 22.24.0 (`nvm use` reads `.nvmrc`).
6. App registered once with `forge register` in `apps/forge` (T01-010); environments `development`,
   `staging` and `production` exist; the app ID is committed in the manifest.
7. Dev control plane reachable over HTTPS (DL-001, T01-013), configured with `FORGE_APP_ID`,
   `FORGE_ALLOWED_ENVIRONMENT_IDS` and the JWKS URL, and the control-plane base URL set as a Forge
   `development` variable. Fallback: local control plane behind an HTTPS tunnel with `forge tunnel`.

Probe modules and functions for Q01–Q03, Q06, Q10 and Q14 live on a spike branch and are deployed to
the `development` environment only; they are never merged into the least-privilege manifest
(S01-DR-043).

```sh
# 0. Toolchain and identity (record outputs in Environment)
nvm use
forge --version
forge login
forge whoami

# 1. Offline verifier tests (no site needed)
pnpm --filter @procedureos/control-plane test -- fit

# 2. Build, lint and deploy to the development environment
pnpm --filter @procedureos/web build
pnpm forge:lint
pnpm forge:deploy:dev            # forge deploy -e development

# 3. Install on DEV-1 (flags [VERIFY: SPK-01])
cd apps/forge
forge install --site <DEV-1 site> --product jira -e development
forge install --site <DEV-1 site> --product confluence -e development   # Q07
forge install --upgrade --site <DEV-1 site> --product jira -e development  # after scope changes

# 4. Observe
forge logs -e development        # fit.verified / fit.rejected lines; redact before saving
curl -sS -D - -o /dev/null "<JWKS URL from Q04>"   # Q05: repeat over 24 h, record headers and kids

# 5. Local loop (optional)
pnpm forge:tunnel

# 6. After writing outcomes
pnpm verify-flags --check
```

Q04 and Q06 need raw request headers. Capture them only with a temporary probe handler on the spike
branch that prints the JOSE header and claim names with values redacted at source; never log or
commit a raw token (S01 design §6). Q11 runs in the `ci-forge` GitHub Environment with the bot
credentials. Q13 uses the production distribution link on the throwaway site.
