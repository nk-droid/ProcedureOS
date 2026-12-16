import {
  BUILTIN_FACT_SCHEMAS,
  RegisteredAdapter,
  contextIssuesOf,
  sha256Canonical,
} from '@procedureos/contracts';
import type {
  ContextIssue,
  ContextSourceDeclaration,
  FactSchemaV1,
  Sha256,
} from '@procedureos/contracts';
import { adapterDeclarationProblems, validateContextProfile } from '@procedureos/extension-sdk';
import type {
  ContextAdapter,
  ContextExtensionRegistry,
  ContextProfileV1,
} from '@procedureos/extension-sdk';
import { contextValidationRejection } from '../app/context-registry.js';
import type { ContextRegistryCatalog, ProvidedFactSchema } from '../app/context-registry.js';

/**
 * The process-global registry of context adapters and context profiles (S05-DR-063, P-05-09).
 * Industry modules and the composition root register at boot, adapters before the profiles
 * that name them; the context registry reads it as its catalog. Registration is idempotent by
 * content: the same ref with other content, a DISCOVERY adapter that claims completeness or a
 * profile that does not validate fails boot with `VALIDATION_FAILED`.
 */

const issue = (path: string, message: string): ContextIssue => ({ path, code: null, message });

function reject(issues: readonly ContextIssue[], what: 'adapter' | 'profile'): never {
  throw contextValidationRejection(issues, [what]);
}

const BUILTINS = new Map<string, FactSchemaV1>(BUILTIN_FACT_SCHEMAS.map((s) => [s.ref, s]));

export class ContextExtensionCatalog implements ContextExtensionRegistry, ContextRegistryCatalog {
  readonly #adapters = new Map<string, { adapter: ContextAdapter; hash: Sha256 }>();
  readonly #profiles = new Map<string, { profile: ContextProfileV1; hash: Sha256 }>();

  registerContextAdapter(adapter: ContextAdapter): void {
    const parsed = RegisteredAdapter.safeParse({
      ref: adapter.ref,
      kind: adapter.kind,
      capabilities: adapter.capabilities,
    });
    if (!parsed.success) reject(contextIssuesOf(parsed.error), 'adapter');
    const problems = adapterDeclarationProblems(parsed.data);
    if (problems.length > 0)
      reject(
        problems.map((p) => issue('capabilities', p)),
        'adapter',
      );
    const hash = sha256Canonical(parsed.data);
    const existing = this.#adapters.get(adapter.ref);
    if (existing !== undefined) {
      if (existing.hash !== hash) {
        reject([issue('ref', 'The adapter is registered with other capabilities')], 'adapter');
      }
      return;
    }
    this.#adapters.set(adapter.ref, { adapter, hash });
  }

  registerContextProfile(profile: ContextProfileV1): void {
    const known = new Map(BUILTINS);
    for (const { schema } of this.factSchemas()) known.set(schema.ref, schema);
    const validation = validateContextProfile(profile, known);
    if (!validation.ok) reject(validation.issues, 'profile');
    const valid = validation.profile;
    const hash = sha256Canonical(valid);
    const existing = this.#profiles.get(valid.ref);
    if (existing !== undefined) {
      if (existing.hash !== hash) {
        reject([issue('ref', 'The profile is registered with other content')], 'profile');
      }
      return;
    }

    const issues: ContextIssue[] = [];
    const declared = new Map(this.sources().map((s) => [s.key, s]));
    valid.sources.forEach((source, i) => {
      const adapter = this.#adapters.get(source.adapterRef)?.adapter;
      if (adapter === undefined) {
        issues.push(issue(`sources[${String(i)}].adapterRef`, 'Unknown adapter'));
      } else if (!adapter.capabilities.objectTypes.includes(source.objectType)) {
        issues.push(issue(`sources[${String(i)}].objectType`, 'The adapter does not read it'));
      }
      if (declared.has(source.key)) {
        issues.push(issue(`sources[${String(i)}].key`, 'Another profile declares the source'));
      }
    });
    valid.factSchemas.forEach((schema, i) => {
      const other = known.get(schema.ref);
      if (other !== undefined && sha256Canonical(other) !== sha256Canonical(schema)) {
        issues.push(issue(`factSchemas[${String(i)}].ref`, 'The schema ref has other content'));
      }
    });
    if (issues.length > 0) reject(issues, 'profile');
    this.#profiles.set(valid.ref, { profile: valid, hash });
  }

  /** The registered adapter of a ref, for the resolver. */
  adapter(ref: string): ContextAdapter | undefined {
    return this.#adapters.get(ref)?.adapter;
  }

  adapters(): readonly RegisteredAdapter[] {
    return [...this.#adapters.values()].map(({ adapter }) => ({
      ref: adapter.ref,
      kind: adapter.kind,
      capabilities: adapter.capabilities,
    }));
  }

  profiles(): readonly ContextProfileV1[] {
    return [...this.#profiles.values()].map(({ profile }) => profile);
  }

  sources(): readonly ContextSourceDeclaration[] {
    return this.profiles().flatMap((p) => p.sources);
  }

  factSchemas(): readonly ProvidedFactSchema[] {
    return this.profiles().flatMap((p) =>
      p.factSchemas
        .filter((schema) => !BUILTINS.has(schema.ref))
        .map((schema) => ({ schema, providedBy: p.ref })),
    );
  }
}
