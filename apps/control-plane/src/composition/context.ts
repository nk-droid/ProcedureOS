import { CONTEXT_EVENTS, buildEventRegistry } from '@procedureos/contracts';
import type { GatewayCall, JiraClient } from '@procedureos/atlassian-gateway';
import type { AuditWriter, Clock, IdGenerator, TrustedContext } from '@procedureos/contracts';
import { KernelOutboxWriter } from '@procedureos/kernel';
import type { Database } from '@procedureos/kernel';
import {
  ContextExtensionCatalog,
  ContextRegistry,
  ContextResolver,
  JiraRegisterAdapter,
  JiraViewerAccess,
  SnapshotWriter,
  SubjectResolution,
} from '../modules/context/index.js';
import { findRegisterAttestation } from '../modules/context/index.js';
import type { AttestedRegister, RegisterBindings, ViewerAccess } from '../modules/context/index.js';
import {
  gatewayJiraRegisterPort,
  gatewaySiteSource,
} from '../modules/context/adapters/jira-register/gateway-port.js';
import { createSiteResolver } from '../modules/context/adapters/jira-register/site-resolver.js';
import {
  GRAPH_DISCOVERY_ADAPTER,
  canonicalRecordScopeValue,
  QUALITY_CONTEXT_PROFILE,
  QUALITY_REGISTER_BINDINGS,
  QUALITY_REGISTER_FIELDS,
  QUALITY_REGISTER_FIELD_MAPPING,
  QUALITY_REGISTER_PROJECT_KEY,
  QUALITY_REGISTER_TEMPLATES,
} from './industry.js';

/** The context module's events; its outbox writer validates against them. */
export const CONTEXT_EVENT_REGISTRY = buildEventRegistry([...CONTEXT_EVENTS]);

/**
 * The S19 default bindings, for a process wired to Jira (a tenant-specific binding replaces them),
 * with the tenant's issue-security attestation of the register when an admin has recorded one
 * (T05-016 thin).
 */
export const QUALITY_BINDINGS: RegisterBindings = {
  async bindingFor(tx, tenant, key) {
    const binding = QUALITY_REGISTER_BINDINGS[key];
    if (binding === undefined) return null;
    const attestation = await findRegisterAttestation(tx, tenant, key);
    if (attestation === null) return binding;
    return {
      ...binding,
      issueSecurityAttestation: {
        attested: true,
        attestedBy: attestation.attestedBy,
        attestedAt: attestation.attestedAt,
        verifiedViaApi: attestation.verifiedViaApi,
      },
    };
  },
};

/** The registers an issue-security attestation covers: every S19 default binding. */
export const QUALITY_ATTESTED_REGISTERS: readonly AttestedRegister[] = Object.keys(
  QUALITY_REGISTER_BINDINGS,
)
  .sort()
  .map((registerKey) => ({ registerKey, projectKey: QUALITY_REGISTER_PROJECT_KEY }));

/** No tenant has register bindings until the settings slice (IF-08) supplies them. */
export const NO_REGISTER_BINDINGS: RegisterBindings = {
  bindingFor: () => Promise.resolve(null),
};

export type ContextCompositionDeps = {
  readonly db: Pick<Database, 'withTenantTx'>;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly audit: AuditWriter;
  /** Industry modules register their adapters, then their profiles (P-05-09). */
  readonly register?: (catalog: ContextExtensionCatalog) => void;
  readonly bindings?: RegisterBindings;
  /**
   * The S15 gateway's Jira clients and the request context source: the register adapter is
   * registered over the gateway-backed port (IF-10), with the S19 manufacturing register data: its
   * context profile, JQL templates, field mapping and default bindings. Field and project IDs are
   * resolved per site at runtime from the exact field names.
   */
  readonly jira?: {
    readonly clients: (call: GatewayCall) => JiraClient;
    readonly context: () => TrustedContext | undefined;
  };
};

export type ComposedContext = {
  readonly catalog: ContextExtensionCatalog;
  readonly registry: ContextRegistry;
  readonly subjects: SubjectResolution;
  readonly resolver: ContextResolver;
  /** The viewer's own access to the sources behind a decision; `null` without Jira. */
  readonly viewer: ViewerAccess | null;
};

/**
 * The context services of a process (S05 §2): the extension catalog, the contract registry
 * (IF-14), subject resolution (IF-17) and the resolver (IF-15) over one snapshot writer. Callers
 * (S09, S10, S13) take what they need when their slices land.
 */
export function composeContext(deps: ContextCompositionDeps): ComposedContext {
  const catalog = new ContextExtensionCatalog();
  let viewer: ViewerAccess | null = null;
  if (deps.jira !== undefined) {
    const gateway = { jira: deps.jira.clients, context: deps.jira.context };
    const port = gatewayJiraRegisterPort(gateway);
    viewer = new JiraViewerAccess(port);
    catalog.registerContextAdapter(
      new JiraRegisterAdapter({
        port,
        templates: QUALITY_REGISTER_TEMPLATES,
        fieldIds: {},
        scopeValue: canonicalRecordScopeValue,
        fieldMappings: { [QUALITY_REGISTER_FIELD_MAPPING.ref]: QUALITY_REGISTER_FIELD_MAPPING },
        site: {
          projectKey: QUALITY_REGISTER_PROJECT_KEY,
          resolver: createSiteResolver({
            source: gatewaySiteSource(gateway),
            clock: deps.clock,
            labels: Object.fromEntries(
              Object.entries(QUALITY_REGISTER_FIELDS).map(([key, f]) => [key, f.label]),
            ),
          }),
        },
      }),
    );
    // Teamwork Graph discovery is declared by the context contract and not wired in R1.
    catalog.registerContextAdapter({
      ...GRAPH_DISCOVERY_ADAPTER,
      query: () => Promise.reject(new Error('Teamwork Graph discovery is not wired')),
    });
    catalog.registerContextProfile(QUALITY_CONTEXT_PROFILE);
  }
  deps.register?.(catalog);
  const registry = new ContextRegistry({ clock: deps.clock, ids: deps.ids, catalog });
  const subjects = new SubjectResolution();
  const writer = new SnapshotWriter({
    ids: deps.ids,
    audit: deps.audit,
    outbox: new KernelOutboxWriter({ ids: deps.ids, events: CONTEXT_EVENT_REGISTRY }),
  });
  const resolver = new ContextResolver({
    db: deps.db,
    clock: deps.clock,
    ids: deps.ids,
    registry,
    catalog,
    subjects,
    bindings: deps.bindings ?? (deps.jira === undefined ? NO_REGISTER_BINDINGS : QUALITY_BINDINGS),
    writer,
  });
  return { catalog, registry, subjects, resolver, viewer };
}
