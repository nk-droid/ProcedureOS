---
id: ADR-010
title: Tenant isolation and installation upgrade strategy
status: Proposed
owner: S03
deciders: [architecture-owner, S03, S02, S22]
ratifyBy: 2026-12-11
date: 2026-12-11
decisions: [D-14, D-20]
spikes: [SPK-01]
---

# ADR-010 — Tenant isolation and installation upgrade strategy

How a Forge installation maps to a ProcedureOS tenant, how tenants are isolated in the control-plane
database, and how installations are upgraded, paused and removed. Source:
`plans/specs/03-tenancy-identity-authorization/design.md` §10.2 and requirements §5 (S03-DR-001 to
S03-DR-011). Task T03-001.

## Context

ADM-001 and ADM-002 require that a multi-product installation (Jira and Confluence on one site) maps
to one tenant, and that tenants are isolated in the database. D-14 proposes tenant = Atlassian site
(`cloudId`) × Forge environment, with one or more installation contexts linked to it and the tenant
ID derived only from verified FIT claims. D-20 fixes the `local`, `dev`, `staging` and `prod`
environments, with the judge deployment in `prod` frozen at submission. D-04 already places all
control-plane state in PostgreSQL 16 with RLS on every tenant table (ADR-004).

Partial SPK-01 evidence from the 2026-12-10 live round trip (Q04, Q14) confirms the FIT claims
`app.installationId`, `app.id`, `app.environment.type`, `app.environment.id` (a full environment
ARI) and `context.cloudId`. It also shows that changing a remote's egress host forces a major
version and an admin re-consent through `forge install --upgrade`. Two questions are still unobserved:

- How Jira and Confluence installations on one site appear (Q07).
- Whether Forge delivers an uninstall event to the remote (S03 Q2).

## Decision drivers

1. **Isolation correctness.** No tenant may read or write another tenant's rows, even when
   application code is wrong (ADM-002, INV-01).
2. **One tenant per site and environment.** Jira and Confluence data for one site must join (process
   evidence spans both products) (ADM-001).
3. **Identity from verified claims only.** Nothing a client sends may choose the tenant (SRS §13.7).
4. **Operational simplicity for R1.** One database, one migration stream and a 12-day schedule.
5. **Safe upgrades and uninstalls.** No data loss on uninstall. Old Forge app versions keep working
   while admins re-consent.

## Options considered

| Option                                                          | Description                                 | Assessment                                                                                                                      |
| --------------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| A. Tenant = `cloudId × environment`, many installation contexts | One tenant per site and Forge environment   | Chosen (D-14): joins Jira and Confluence data; the key comes from verified claims                                               |
| B. Tenant per installation                                      | Separate tenant for Jira and for Confluence | Rejected: splits one site's data and duplicates roles and settings                                                              |
| C. Shared schema + forced RLS + composite FKs                   | Database-enforced isolation in one schema   | Chosen (with D-04): independent second barrier under the app-layer tenant filter                                                |
| D. Schema or database per tenant                                | Physical separation                         | Rejected for R1/R2 (migration fan-out, pool sizing, operations cost); a dedicated database for large tenants stays an R3 option |

## Decision

Options A and C.

1. **Tenant key.**
   - The tenant is identified by `(cloud_id, environment)`, with at most one non-`DELETED` tenant per
     key, enforced by a partial unique index (S03-DR-001).
   - Installation contexts link to the tenant as `tenant_installations` rows keyed by
     `(installation_id, installation_context)` (S03-DR-002).
   - Until SPK-01 Q07 reports, the installation context is the site ARI
     `ari:cloud:platform::site/<cloudId>`, built from the verified `context.cloudId` claim
     [VERIFY: SPK-01].
   - Production, staging and development never share a tenant or a control plane.
2. **Isolation.**
   - All tenants share one PostgreSQL schema layout.
   - Every tenant table has forced RLS keyed by `current_setting('app.tenant_id')`, plus composite
     `(tenant_id, id)` foreign keys.
   - The application role cannot insert tenants or installations.
   - Before a tenant is known, the only read path is the `SECURITY DEFINER` functions
     `tenancy.resolve_installation` and `tenancy.provision_tenant`. These are owned by the
     `NOLOGIN` role `pos_tenant_resolver`, which can read only the identity columns (S03-DR-011).
3. **Provisioning.**
   - A tenant is provisioned lazily on the first verified invocation.
   - Provisioning creates the tenant, installation, settings, template roles and policy version 1
     in one transaction.
   - Only `ACTIVE` tenants bind to a request.
   - Lifecycle events reconcile the same rows idempotently (S03-DR-002, T03-007).
4. **Uninstall.** Uninstall pauses the tenant and never deletes it.
   - The uninstall is detected by a lifecycle event if Forge delivers one [VERIFY: SPK-01], or
     else by S15 when app-context calls fail with an installation-revoked error.
   - After the grace period, the S22 deletion workflow runs.
   - A reinstall within the grace period reactivates the same tenant. A reinstall after `DELETED`
     creates a new tenant, and tombstones are never reused (S03-DR-007, S03-DR-008).
5. **Upgrades.**
   - Database migrations are expand/contract, forward-only and backward compatible with the
     previous release.
   - `/v1` contracts change only additively.
   - The control plane serves Forge app versions N and N-1 for up to 90 days.
   - Per-tenant upgrade steps run as idempotent jobs keyed `tenant-upgrade:<tenantId>:<stepKey>`
     (S03-DR-009).
   - Template upgrades never alter custom roles or assignments.
   - When an upgrade needs new scopes or egress hosts, the old app version keeps working until an
     admin re-consents, and the admin overview shows "upgrade pending consent" (E26).
6. **R3 option.** A dedicated database per large tenant sits behind the same resolver, with a
   `data_plane` pointer on the tenant row, for residency. It is not built in R1 or R2.

## Consequences

- (+) Jira and Confluence surfaces on one site resolve to one tenant, so evidence, roles and settings
  are shared (S03-AC-002).
- (+) Two independent barriers: the app-layer tenant filter (`TenantRepository`) and forced RLS. A
  missing `WHERE tenant_id` returns no rows instead of another tenant's rows.
- (+) The tenant cannot be chosen by a client. Identity fields in request bodies are ignored and
  counted (`pos_security_client_identity_field_ignored_total`).
- (−) All tenants share one database failure domain. This is mitigated by Multi-AZ PostgreSQL (S22).
- (−) Every new tenant table must enable and force RLS and carry `tenant_id`. The S21 cross-tenant
  suite has to cover each one.
- (−) Version skew between Forge app N-1 and control plane N has to be tested on every release (S22
  install/upgrade matrix).
- (−) A changed remote egress host forces a major version and admin re-consent (SPK-01 Q14), so the
  production hostname must be pinned before submission.

## Compliance checks

- RLS on every tenant table:
  - the kernel `rls-cross-tenant` coverage test and `crossTenantHarness` (T02-011);
  - S03-AC-005 for S03 repositories;
  - S21 INV-01 suite.
- Resolver privileges: `tenancy-migrations` integration tests prove that `pos_app` cannot insert
  tenants or installations, and that the resolver role can read only identity columns.
- Lazy provisioning and binding (`tenant-resolution` integration tests): one tenant per key, only
  `ACTIVE` tenants bind, and 20 concurrent first invocations converge on one tenant (S03-AC-003).
- Lifecycle idempotency: S03-AC-001 (LIVE) and S03-AC-034 (T03-007).
- Upgrade compatibility: the N-1 installation upgrade tests (T03-050) and the S22 install/upgrade
  matrix.

## Revisit triggers

- SPK-01 Q07 shows separate installation IDs or different `cloudId` values per product on one
  site. In that case: keep the `cloudId` key, link more installation contexts, and amend item 1.
  No schema change is expected.
- Forge exposes an uninstall lifecycle event. Then S15 revocation detection becomes a fallback only.
- A customer needs data residency or a dedicated database (R3 option, item 6).
- The cross-tenant suite or a penetration test finds a path that bypasses RLS.

## Evidence

- `spikes/SPK-01-forge-remote.md`: status `IN_PROGRESS`. Q04 and Q14 are `PARTIAL`, from
  [q00](spikes/evidence/SPK-01/20261210-q00-live-round-trip.json).
- Implementation:
  - `apps/control-plane/migrations/0005_tenancy_core.sql` and `0006_tenancy_resolver_fn.sql`
  - `apps/control-plane/src/modules/tenancy/`
  - integration tests `tenancy-migrations` and `tenant-resolution`

### Open verification items

Each item lists the S03 statement it covers and the date S03 needs the answer by: S03 requirements
§9.3 for Q1, Q2, Q4 and Q5, and the IF-10 transport date (T15-006) for `api_base_url`. Every open
item is owned by the SPK-01 operator.

| Item                                                                                                     | S03 reference            | SPK-01 question | Needed by  | Status                                                                                                       |
| -------------------------------------------------------------------------------------------------------- | ------------------------ | --------------- | ---------- | ------------------------------------------------------------------------------------------------------------ |
| FIT claim names for installation, environment and site; whether `cloudId` is explicit                    | A1, Q1, design §3 / §5   | Q04             | 2026-12-11 | Resolved: `app.installationId`, `app.environment.type`/`id`, `context.cloudId` (explicit)                    |
| Principal `accountId` claim path for user-initiated calls                                                | S03-DR-022               | Q04             | 2026-12-11 | Open [VERIFY: SPK-01]                                                                                        |
| Jira and Confluence on one site: one installation with several contexts, or one installation per product | S03-DR-002, Q5           | Q07             | 2026-12-11 | Open [VERIFY: SPK-01]                                                                                        |
| Uninstall lifecycle event delivered to the remote                                                        | S03-DR-007, Q2           | Q03             | 2026-12-11 | Open [VERIFY: SPK-01]                                                                                        |
| Installing user identified in the `installed` payload                                                    | S03-DR-028, Q4           | Q03             | 2026-12-11 | Open [VERIFY: SPK-01]                                                                                        |
| `api_base_url` available from the FIT for transport (b)                                                  | design §3 `api_base_url` | Q06             | 2026-12-13 | Open [VERIFY: SPK-01]                                                                                        |
| Scope or egress change forces admin re-consent; old version keeps working until then                     | E26, T03-050             | Q14             | 2026-12-11 | Partial: an egress change forces a major version and re-consent; the product consent screen was not captured |

## Addenda

None.
