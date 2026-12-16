import { CONTEXT_EVENTS, buildEventRegistry } from '@procedureos/contracts';
import type { AuditWriter, Clock, IdGenerator } from '@procedureos/contracts';
import { KernelOutboxWriter } from '@procedureos/kernel';
import type { Database } from '@procedureos/kernel';
import {
  ContextExtensionCatalog,
  ContextRegistry,
  ContextResolver,
  SnapshotWriter,
  SubjectResolution,
} from '../modules/context/index.js';
import type { RegisterBindings } from '../modules/context/index.js';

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
