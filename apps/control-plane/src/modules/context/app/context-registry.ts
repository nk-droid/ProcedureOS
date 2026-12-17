import {
  BUILTIN_FACT_SCHEMAS,
  ContextRegistrySnapshotV1,
  FactSchemaV1,
  buildRegistrySnapshot,
  contextIssuesOf,
  normalizeContextDeclaration,
  parseContextRef,
  sha256Canonical,
} from '@procedureos/contracts';
import type {
  CctId,
  Clock,
  ContextIssue,
  ContextDeclarationBinding,
  ContextSourceDeclaration,
  ContextValidationDetailCode,
  ContextVersionedRef,
  DataOrigin,
  ExportedRegistrySnapshot,
  FactSchemaOrigin,
  FieldError,
  FscId,
  IdGenerator,
  JsonValue,
  RegisteredAdapter,
  RegistryFactSchemaEntry,
  Sha256,
  TenantId,
  Tx,
} from '@procedureos/contracts';
import { DomainRejection, KernelInvariantError, fieldError } from '@procedureos/kernel';
import { contractRefsOf, validateContractWith } from '../domain/contract-rules.js';
import type { ContractValidation, RegistryView } from '../domain/contract-rules.js';
import {
  findPublishedContract,
  findSandboxContract,
  insertContract,
  insertFactSchema,
  listFactSchemas,
  readFactSchema,
} from '../infra/registry-repository.js';
import type {
  RegisteredFor,
  StoredContract,
  StoredFactSchema,
} from '../infra/registry-repository.js';

/**
 * The context registry (IF-14, S05 design §4.6): fact schemas and context contracts, validated,
 * hashed and stored immutably, and the deterministic export the compiler compiles against
 * (S05-DR-039, -045 – -048). Adapters and source declarations are in-process registrations the
 * catalog supplies; schemas and contracts are tenant rows.
 */

/** Adapters and profile source declarations known to this process. */
export type ContextRegistryCatalog = {
  adapters(): readonly RegisteredAdapter[];
  sources(): readonly ContextSourceDeclaration[];
  /** Fact schemas context profiles add (origin `INDUSTRY_PROFILE`). */
  factSchemas(): readonly ProvidedFactSchema[];
};

/** A fact schema a context profile supplies. */
export type ProvidedFactSchema = {
  readonly schema: FactSchemaV1;
  readonly providedBy: ContextVersionedRef;
};

type Provision = {
  readonly schema: FactSchemaV1;
  readonly origin: FactSchemaOrigin;
  readonly providedBy: ContextVersionedRef | null;
};

export type ContextRegistryOptions = {
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly catalog: ContextRegistryCatalog;
};

export type RegisterContractInput = {
  /** A `ContextContractV1`, unvalidated. */
  readonly contract: unknown;
  readonly registeredFor?: RegisteredFor;
  readonly dataOrigin: DataOrigin;
  readonly namespace?: string | null;
  /** Principal reference, e.g. `user:<accountId>`. */
  readonly createdBy: string;
};

export type RegisteredContract = {
  readonly id: CctId;
  readonly ref: ContextVersionedRef;
  readonly hash: Sha256;
  /** False when the same content was already registered (S05-DR-039). */
  readonly created: boolean;
};

export type RegisterFactSchemaInput = {
  readonly schema: unknown;
  readonly origin: FactSchemaOrigin;
  readonly providedBy: ContextVersionedRef | null;
  readonly createdBy: string;
};

export type RegisteredFactSchema = {
  readonly id: FscId;
  readonly ref: ContextVersionedRef;
  readonly hash: Sha256;
  readonly created: boolean;
};

/** The principal recorded for rows the registry materializes itself. */
export const REGISTRY_ACTOR = 'app:CONTEXT_REGISTRY';

/** `VALIDATION_FAILED` with one field error per issue, detail codes as `CUSTOM:<code>`. */
export function contextValidationRejection(
  issues: readonly ContextIssue[],
  prefix: readonly string[],
): DomainRejection {
  const fieldErrors: FieldError[] = issues.map((i) =>
    fieldError(
      i.path === '' ? prefix : [...prefix, i.path],
      i.code === null ? 'INVALID_FORMAT' : `CUSTOM:${i.code}`,
    ),
  );
  const codes = [...new Set(issues.map((i) => i.code).filter((c) => c !== null))];
  return new DomainRejection('VALIDATION_FAILED', {
    fieldErrors,
    reason: codes.length > 0 ? codes.join(',') : 'CONTEXT_INVALID',
  });
}

const conflict = (code: ContextValidationDetailCode, path: readonly string[]) =>
  new DomainRejection('VALIDATION_FAILED', {
    fieldErrors: [fieldError(path, `CUSTOM:${code}`)],
    reason: code,
  });

function storedSchemaBody(stored: StoredFactSchema): FactSchemaV1 {
  const parsed = FactSchemaV1.safeParse(stored.body);
  if (!parsed.success) {
    throw new KernelInvariantError(
      'context.stored_value_invalid',
      `stored fact schema ${stored.ref} is malformed`,
    );
  }
  return parsed.data;
}

export class ContextRegistry {
  readonly #clock: Clock;
  readonly #ids: IdGenerator;
  readonly #catalog: ContextRegistryCatalog;

  constructor(options: ContextRegistryOptions) {
    this.#clock = options.clock;
    this.#ids = options.ids;
    this.#catalog = options.catalog;
  }

  /**
   * Stores a fact schema once per tenant and ref (S05-DR-048). An equal body is a no-op; another
   * body under the same ref is `SCHEMA_VERSION_CONFLICT`.
   */
  async registerFactSchema(
    tx: Tx,
    tenantId: TenantId,
    input: RegisterFactSchemaInput,
  ): Promise<RegisteredFactSchema> {
    const parsed = FactSchemaV1.safeParse(input.schema);
    if (!parsed.success) {
      throw contextValidationRejection(contextIssuesOf(parsed.error), ['payload', 'schema']);
    }
    const schema = parsed.data;
    const hash = sha256Canonical(schema);
    const settle = (stored: StoredFactSchema): RegisteredFactSchema => {
      if (stored.hash !== hash) {
        throw conflict('SCHEMA_VERSION_CONFLICT', ['payload', 'schema', 'ref']);
      }
      return { id: stored.id, ref: stored.ref, hash, created: false };
    };

    const existing = await readFactSchema(tx, tenantId, schema.ref);
    if (existing !== null) return settle(existing);
    const ref = parseContextRef(schema.ref, 'schema');
    if (!ref.ok) throw conflict('SCHEMA_UNKNOWN', ['payload', 'schema', 'ref']);
    const inserted = await insertFactSchema(tx, tenantId, {
      id: this.#ids.next('fsc'),
      ref: schema.ref,
      key: ref.value.key,
      version: ref.value.version,
      body: schema as unknown as JsonValue,
      hash,
      origin: input.origin,
      providedBy: input.providedBy,
      createdBy: input.createdBy,
      createdAt: this.#clock.now(),
    });
    if (inserted !== null) return { id: inserted.id, ref: inserted.ref, hash, created: true };
    const winner = await readFactSchema(tx, tenantId, schema.ref);
    if (winner === null) {
      throw new KernelInvariantError(
        'context.fact_schema_conflict_unresolved',
        `fact schema insert for ${schema.ref} conflicted but no schema was found`,
      );
    }
    return settle(winner);
  }

  /** Built-in schemas, then the ones context profiles add. */
  #provisions(): readonly Provision[] {
    return [
      ...BUILTIN_FACT_SCHEMAS.map((schema) => ({
        schema,
        origin: 'BUILTIN' as const,
        providedBy: null,
      })),
      ...this.#catalog.factSchemas().map(({ schema, providedBy }) => ({
        schema,
        origin: 'INDUSTRY_PROFILE' as const,
        providedBy,
      })),
    ];
  }

  /**
   * Materializes the built-in and profile-supplied fact schemas for the tenant; idempotent
   * (design §3.2).
   */
  async ensureBuiltins(tx: Tx, tenantId: TenantId): Promise<void> {
    for (const { schema, origin, providedBy } of this.#provisions()) {
      await this.registerFactSchema(tx, tenantId, {
        schema,
        origin,
        providedBy,
        createdBy: REGISTRY_ACTOR,
      });
    }
  }

  /** The tenant's schemas with the provided ones it has not materialized yet. */
  async #factSchemas(tx: Tx, tenantId: TenantId): Promise<readonly RegistryFactSchemaEntry[]> {
    const stored = await listFactSchemas(tx, tenantId);
    const entries: RegistryFactSchemaEntry[] = stored.map((s) => ({
      ref: s.ref,
      hash: s.hash,
      origin: s.origin,
      providedBy: s.providedBy,
      body: storedSchemaBody(s),
    }));
    for (const { schema, origin, providedBy } of this.#provisions()) {
      if (!entries.some((e) => e.ref === schema.ref)) {
        entries.push({
          ref: schema.ref,
          hash: sha256Canonical(schema),
          origin,
          providedBy,
          body: schema,
        });
      }
    }
    return entries;
  }

  async #view(tx: Tx, tenantId: TenantId): Promise<RegistryView> {
    const schemas = await this.#factSchemas(tx, tenantId);
    return {
      adapters: new Map(this.#catalog.adapters().map((a) => [a.ref, a])),
      sources: new Map(this.#catalog.sources().map((s) => [s.key, s])),
      factSchemas: new Map(schemas.map((s) => [s.ref, s.body])),
    };
  }

  /** Diagnostics for S06 (design §4.1): no writes; the same codes registration raises. */
  async validateContract(tx: Tx, tenantId: TenantId, value: unknown): Promise<ContractValidation> {
    return validateContractWith(value, await this.#view(tx, tenantId));
  }

  /**
   * Registers a contract immutably, idempotent by `(key, version, hash)` (S05-DR-039). A published
   * `key@version` with another hash is `CONTRACT_VERSION_CONFLICT`; a sandbox draft may register
   * the same version again with new content.
   */
  async registerContract(
    tx: Tx,
    tenantId: TenantId,
    input: RegisterContractInput,
  ): Promise<RegisteredContract> {
    await this.ensureBuiltins(tx, tenantId);
    const validation = await this.validateContract(tx, tenantId, input.contract);
    if (!validation.ok) {
      throw contextValidationRejection(validation.issues, ['payload', 'contract']);
    }
    const { contract, ref, hash } = validation;
    const sandbox = input.dataOrigin === 'SANDBOX';
    const find = () =>
      sandbox
        ? findSandboxContract(tx, tenantId, contract.key, contract.version, hash)
        : findPublishedContract(tx, tenantId, contract.key, contract.version);
    const settle = (stored: StoredContract): RegisteredContract => {
      if (stored.hash !== hash) {
        throw conflict('CONTRACT_VERSION_CONFLICT', ['payload', 'contract', 'version']);
      }
      return { id: stored.id, ref: stored.ref, hash, created: false };
    };

    const existing = await find();
    if (existing !== null) return settle(existing);
    const inserted = await insertContract(tx, tenantId, {
      id: this.#ids.next('cct'),
      ref,
      key: contract.key,
      version: contract.version,
      hash,
      body: contract as unknown as JsonValue,
      ...contractRefsOf(contract),
      registeredFor: input.registeredFor ?? {},
      dataOrigin: input.dataOrigin,
      namespace: input.namespace ?? null,
      createdBy: input.createdBy,
      createdAt: this.#clock.now(),
    });
    if (inserted !== null) return { id: inserted.id, ref, hash, created: true };
    const winner = await find();
    if (winner === null) {
      throw new KernelInvariantError(
        'context.contract_conflict_unresolved',
        `contract insert for ${ref} conflicted but no contract was found`,
      );
    }
    return settle(winner);
  }

  /**
   * The binding a PDL document's inline declaration normalizes with (P-05-16): the procedure key,
   * its revalidation checkpoints, its qualification scope dimensions in the order the profile
   * sources list them, and the profile source declarations.
   */
  declarationBinding(document: Readonly<Record<string, unknown>>): ContextDeclarationBinding {
    const sources = this.#catalog.sources();
    const strings = (value: unknown): string[] =>
      Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
    const scope = document['qualificationScope'];
    const bindings =
      typeof scope === 'object' && scope !== null && !Array.isArray(scope)
        ? (scope as Record<string, unknown>)['bindings']
        : undefined;
    const declared =
      typeof bindings === 'object' && bindings !== null && !Array.isArray(bindings)
        ? Object.keys(bindings)
        : [];
    const canonical = [...new Set(sources.flatMap((s) => s.scopeFields))];
    const dimensions = [
      ...canonical.filter((d) => declared.includes(d)),
      ...declared.filter((d) => !canonical.includes(d)).sort(),
    ];
    return {
      key: typeof document['key'] === 'string' ? document['key'] : '',
      checkpoints: strings(document['revalidationCheckpoints']),
      subjectScope:
        declared.length > 0
          ? { kind: 'QUALIFICATION_SCOPE', dimensions }
          : { kind: 'GENERIC', dimensions: [] },
      sources: Object.fromEntries(sources.map((s) => [s.key, { adapterRef: s.adapterRef }])),
    };
  }

  /**
   * Registers the contract `ref` names from the PDL document of the version that declares it,
   * when the tenant has not registered it yet (IF-14). A run's first resolution registers what its
   * pinned version declares, as evidence contracts are registered on first need (S12), so the
   * contract a run resolves against is exactly the published one. Idempotent; a document that
   * declares no inline contract, or one under another ref, registers nothing. Sandbox runs
   * register their drafts themselves.
   */
  async ensureDeclaredContract(
    tx: Tx,
    tenantId: TenantId,
    input: {
      readonly ref: string;
      readonly document: Readonly<Record<string, unknown>>;
      readonly dataOrigin: DataOrigin;
      readonly createdBy: string;
    },
  ): Promise<'PRESENT' | 'REGISTERED' | 'NOT_DECLARED'> {
    if (input.dataOrigin === 'SANDBOX') return 'NOT_DECLARED';
    const ref = parseContextRef(input.ref, 'context-contract');
    if (!ref.ok) return 'NOT_DECLARED';
    if ((await findPublishedContract(tx, tenantId, ref.value.key, ref.value.version)) !== null) {
      return 'PRESENT';
    }
    const declared = input.document['contextContract'];
    if (typeof declared !== 'object' || declared === null || 'ref' in declared) {
      return 'NOT_DECLARED';
    }
    const normalized = normalizeContextDeclaration(
      { contextContract: declared, contextFacts: input.document['contextFacts'] ?? {} },
      this.declarationBinding(input.document),
    );
    if (!normalized.ok) throw contextValidationRejection(normalized.issues, ['contextContract']);
    const { key, version } = normalized.contract;
    if (key !== ref.value.key || version !== ref.value.version) return 'NOT_DECLARED';
    await this.registerContract(tx, tenantId, {
      contract: normalized.contract,
      dataOrigin: input.dataOrigin,
      createdBy: input.createdBy,
    });
    return 'REGISTERED';
  }

  /** A fact schema by ref, stored or built in. */
  async getFactSchema(tx: Tx, tenantId: TenantId, ref: string): Promise<FactSchemaV1 | null> {
    const stored = await readFactSchema(tx, tenantId, ref);
    if (stored !== null) return storedSchemaBody(stored);
    return this.#provisions().find((p) => p.schema.ref === ref)?.schema ?? null;
  }

  /** Registered adapters by ref. */
  getAdapterCapabilities(): readonly RegisteredAdapter[] {
    return [...this.#catalog.adapters()].sort((a, b) => (a.ref < b.ref ? -1 : 1));
  }

  /**
   * The registry export for the compiler (S05-DR-047): schemas, adapter capabilities and source
   * declarations, canonical and hashed. It reads only; identical registries export identical
   * bytes in any process.
   */
  async exportRegistrySnapshot(tx: Tx, tenantId: TenantId): Promise<ExportedRegistrySnapshot> {
    const exported = buildRegistrySnapshot({
      factSchemas: await this.#factSchemas(tx, tenantId),
      adapters: this.#catalog.adapters(),
      sources: this.#catalog.sources(),
    });
    const checked = ContextRegistrySnapshotV1.safeParse(exported.snapshot);
    if (!checked.success) {
      throw new KernelInvariantError(
        'context.registry_snapshot_invalid',
        `registry export is invalid at ${contextIssuesOf(checked.error)
          .map((i) => i.path)
          .join(', ')}`,
      );
    }
    return exported;
  }
}
