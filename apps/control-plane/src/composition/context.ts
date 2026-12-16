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
  SnapshotWriter,
  SubjectResolution,
} from '../modules/context/index.js';
import type { RegisterBindings } from '../modules/context/index.js';
import { gatewayJiraRegisterPort } from '../modules/context/adapters/jira-register/gateway-port.js';

/** The context module's events; its outbox writer validates against them. */
export const CONTEXT_EVENT_REGISTRY = buildEventRegistry([...CONTEXT_EVENTS]);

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
   * registered over the gateway-backed port (IF-10). Registered templates and field mappings come
   * with the industry profile (`registerData`).
   */
  readonly jira?: {
    readonly clients: (call: GatewayCall) => JiraClient;
    readonly context: () => TrustedContext | undefined;
  };
  readonly registerData?: {
    readonly templates: Readonly<Record<string, string>>;
    readonly fieldIds: Readonly<Record<string, string>>;
    readonly fieldMappings: ConstructorParameters<typeof JiraRegisterAdapter>[0]['fieldMappings'];
  };
};

export type ComposedContext = {
  readonly catalog: ContextExtensionCatalog;
  readonly registry: ContextRegistry;
  readonly subjects: SubjectResolution;
  readonly resolver: ContextResolver;
};

/**
 * The context services of a process (S05 §2): the extension catalog, the contract registry
 * (IF-14), subject resolution (IF-17) and the resolver (IF-15) over one snapshot writer. Callers
 * (S09, S10, S13) take what they need when their slices land.
 */
export function composeContext(deps: ContextCompositionDeps): ComposedContext {
  const catalog = new ContextExtensionCatalog();
  if (deps.jira !== undefined) {
    catalog.registerContextAdapter(
      new JiraRegisterAdapter({
        port: gatewayJiraRegisterPort({ jira: deps.jira.clients, context: deps.jira.context }),
        templates: deps.registerData?.templates ?? {},
        fieldIds: deps.registerData?.fieldIds ?? {},
        fieldMappings: deps.registerData?.fieldMappings ?? {},
      }),
    );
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
    bindings: deps.bindings ?? NO_REGISTER_BINDINGS,
    writer,
  });
  return { catalog, registry, subjects, resolver };
}
