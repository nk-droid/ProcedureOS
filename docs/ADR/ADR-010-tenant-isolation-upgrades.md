---
id: ADR-010
title: Tenant isolation and installation upgrade strategy
status: Proposed
owner: S03
deciders: [architecture-owner, S03, S02, S22]
ratifyBy: 2026-12-11
date: 2026-12-10
decisions: [D-14, D-20]
spikes: [SPK-01]
---

# ADR-010 — Tenant isolation and installation upgrade strategy

`Proposed` stub created by S01 (T01-015). S03 completes it from the draft decision content in
`plans/specs/03-tenancy-identity-authorization/design.md` §10.2 and ratifies it through `README.md`
(task T03-001).

## Context

ADM-001 and ADM-002 require that a multi-product installation (Jira and Confluence on one site) maps
to one tenant and that tenants are isolated in the database. D-14 proposes tenant = Atlassian site
(cloudId) × Forge environment, with one or more installation contexts linked to it and the tenant ID
derived only from verified FIT claims. D-20 fixes the `local`, `dev`, `staging` and `prod`
environments, with the judge deployment in `prod` frozen at submission. Per-product installation
IDs, lifecycle events (including whether an uninstall event exists) and whether Forge upgrades
require admin re-consent for new scopes are unconfirmed until SPK-01 reports [VERIFY: SPK-01].

## Decision drivers

Requirements in scope (T03-001): ADM-001, ADM-002, S03-DR-001, S03-DR-007 to S03-DR-009, S03-DR-011.
S03 ranks the drivers in the ratification PR.

## Options considered

| Option                                                          | Description                                 | Assessment                                                                                       |
| --------------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| A. Tenant = `cloudId × environment`, many installation contexts | One tenant per site and Forge environment   | Draft: proposed (D-14)                                                                           |
| B. Tenant per installation                                      | Separate tenant for Jira and for Confluence | Draft: rejected (splits Jira/Confluence data)                                                    |
| C. Shared schema + forced RLS + composite FKs                   | Database-enforced isolation in one schema   | Draft: proposed (with D-04)                                                                      |
| D. Schema or database per tenant                                | Physical separation                         | Draft: rejected for R1/R2 (operations cost); dedicated database per large tenant is an R3 option |

## Decision

To be ratified by 2026-12-11 by S03.

## Consequences

To be completed at ratification.

## Compliance checks

To be completed at ratification. Candidate checks from the draft: RLS tested on every table (S21
cross-tenant suite); version-skew tests in the S22 install/upgrade matrix.

## Revisit triggers

To be completed at ratification.

## Evidence

- Required: SPK-01 Q04 (FIT claims), Q07 (Jira + Confluence installation contexts) and Q14 (consent
  on scope changes) in `spikes/SPK-01-forge-remote.md` (currently `OPEN`).

## Addenda

None.
