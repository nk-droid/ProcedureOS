---
title: Sample workspace threat model
owner: S03
version: 0
---

# Sample workspace threat model

This note covers the sample workspace of the judge path (plans/specs/00-program/judge-path-and-ai-drafter.md §3, A1–A3). A person alone on their own Atlassian site loads a sample workspace, switches between three fictional personas and walks the demo story, separation-of-duties refusals included. It extends [THREAT-MODEL.md](THREAT-MODEL.md) at TB-01, TB-03, TB-04 and TB-06. Data classes follow [DATA-CLASSIFICATION.md](DATA-CLASSIFICATION.md).

## 1. Design in one paragraph

Each live tenant may point at one sample tenant (`public.sample_workspaces`, migration 0032). A sample tenant is an ordinary tenant row of kind `SAMPLE`, isolated by the same row-level security as every tenant. Only the SECURITY DEFINER function `tenancy.provision_sample_tenant` creates one, and only for an active live tenant bound to the transaction. `loadSampleWorkspace` creates and fills it. `resetSampleWorkspace` creates a fresh one and suspends the old one, which is never deleted because `pos_app` has no `DELETE`. The loader sends every command through the real command bus as a persona, so authorization, SoD, idempotency, audit and outbox apply as for people. A person's request reaches the sample tenant only through two headers: `x-pos-workspace: sample` and `x-pos-persona: <key>`. An agent's call reaches it only through `workspace: "sample"` in the tool's input (§2).

## 2. Trust decisions

- **Workspace and persona are routing inputs, not identity.** The context builder still verifies the Forge Invocation Token and resolves the live tenant from it. Only then does it read the headers. A `SAMPLE` context swaps three things: the tenant becomes the live tenant's current `READY` sample tenant, the principal becomes the persona, and the verified account is recorded as `operator`. Nothing in a request body can choose a tenant, a persona or an operator. One thing in a body chooses a workspace: the `workspace` input of an agent tool.
- **Persona switching cannot happen in `LIVE`.** No code path sets a persona principal without `workspace: 'SAMPLE'`, and a `SAMPLE` context always carries the sample tenant. The tenant comes from the database pointer of the verified live tenant, never from the request. These requests are refused:
  - a persona header without the workspace header (400, `SAMPLE_WORKSPACE_REQUIRED`);
  - a sample workspace header without a persona (400, `SAMPLE_PERSONA_REQUIRED`);
  - an unknown persona key (400, `SAMPLE_PERSONA_UNKNOWN`);
  - a sample request when the tenant has no ready sample workspace (412, `SAMPLE_WORKSPACE_NOT_FOUND`);
  - a non-user principal, or a route without a required tenant (403, `SAMPLE_WORKSPACE_NOT_ALLOWED`);
  - a repeated or malformed workspace header (400, `SAMPLE_WORKSPACE_INVALID`).
- **An agent reads the sample workspace and does nothing else there.** A tool call whose input says `sample` is moved by `ContextBuilder.sampleForAgent`, after the same token check and from the same database pointer. The server fixes the persona (`requester-author`), keeps the principal type `AGENT_ON_BEHALF_OF_USER`, records the verified account as operator and hands over an empty token vault. The tool gets a bus port without a command dispatcher, so every command is refused before it reaches the bus, and `draft-from-sop` stops earlier still. Text in a page or an issue could talk a model into setting `sample`; it would then read fictional data, and the answer says so. The persona headers stay refused for agents.
- **Personas are synthetic principals.** Their account IDs are `sample:<key>`. No Atlassian account ID matches `^sample:`, so a persona cannot collide with a real person in the live tenant. Their roles come from the COMPACT_3 seed plan, applied inside the sample tenant only.
- **No Atlassian call in a sample context.** Jira and Confluence ports are wrapped: a `SAMPLE` context gets fixture implementations (`modules/sample/fixtures`). The gateway core also throws `SampleWorkspaceCallError` before any I/O for a `SAMPLE` context, so a port left unwrapped fails closed. In a sample context the forwarded token vault is cleared, so no user or app token of the real person is reachable. Context read from fixtures carries the notice "Sample context, not from your Jira".

## 3. STRIDE

<!-- prettier-ignore -->
| STRIDE | Threat | Mitigation | Verification |
| --- | --- | --- | --- |
| S | A caller sends `x-pos-persona` to act as a privileged principal in the live tenant. | Personas resolve only in a `SAMPLE` context, whose tenant is the sample tenant; a persona header without the workspace header is refused. | `sample-workspace.test.ts` routing cases; `context-builder.test.ts` |
| S | A caller reaches another tenant's sample workspace. | The sample tenant is read from the pointer of the FIT-verified live tenant, under that tenant's RLS binding. | `context-builder.test.ts`; isolation cases |
| T | A sample row is mistaken for live business data, or the reverse. | Every row of a sample tenant is `SYNTHETIC`, through column defaults (`tenancy.current_data_origin()`), the audit and outbox writers, and the commands that set an origin themselves. RLS keeps the tenants apart. | "marks every sample row SYNTHETIC"; RLS case as `pos_app` |
| R | The real person behind a persona denies an action, or a persona action is attributed to the wrong person. | Each sample audit row names the persona as the principal and the verified account as `operator_ref`, which is hash-chained when present. | "records the persona as actor and the judge as operator" |
| S, E | An agent call names a persona or a tenant, or starts work in the sample workspace. | The route reads neither from the body; the persona is a constant and the port has no command dispatcher. | `agent-route.test.ts` "opens the sample workspace read-only"; `sample-workspace.test.ts` "starts no draft there" |
| I | Live data appears in the sample, or sample fixtures are taken for the person's Jira. | No live port is reachable from a sample context, and the gateway throws on one. Fixture context is labelled. Sample counts come only from the sample tenant. | "made no Atlassian call while the personas worked"; gateway guard case |
| D | Repeated loads or resets create tenants without bound. | A load is idempotent while the workspace is `READY` or a load is in progress. Reset is refused while a load runs, and a retired tenant is suspended. One load sends about 55 commands, measured at about 2.6 s in integration. | "is idempotent"; reset case |
| E | Sample personas' roles leak into the live tenant, or a judge gains live permissions by loading a sample. | Seeding runs inside the sample tenant only. `loadSampleWorkspace` changes nothing in the live tenant except the pointer. It requires an active Atlassian account and runs `AUTHENTICATED_ONLY`, with no permission granted. | isolation cases; SoD cases in the tour |

## 4. Residual risks and open items

- Suspended sample tenants accumulate until a retention job removes them. It is not built, and every retired tenant ID is kept in `sample_workspaces.retired_tenant_ids`.
- The loader runs inside the `loadSampleWorkspace` request, after its transaction commits. If the process dies mid-load, the pointer stays `LOADING` for 120 s and then counts as failed. The next load then creates a fresh tenant and suspends the half-filled one.
- Custom request headers are assumed to pass through `invokeRemote` unchanged [VERIFY: SPK-01 Q01].
- The AI drafter's tour step (A3 step 6) is a hook that answers false until part B lands.
