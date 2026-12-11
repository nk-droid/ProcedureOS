import { isAuthenticatedOnly } from '../pipeline/definition-checks.js';
import { QueryDefinitionError } from './define-query.js';
import type { QueryDefinition } from './define-query.js';

/** Any registered query. */
export type AnyQueryDefinition = QueryDefinition;

/**
 * Every query the process serves (S02-DR-034). Filled while composing the process, then sealed.
 * `AUTHENTICATED_ONLY` and `tenantBinding: 'OPTIONAL'` are accepted from the kernel only.
 */
export class QueryRegistry {
  readonly #definitions = new Map<string, AnyQueryDefinition>();
  #sealed = false;

  /** Registers a module query; it must name a permission and bind a tenant. */
  register(definition: AnyQueryDefinition): this {
    if (isAuthenticatedOnly(definition.permission) || definition.tenantBinding === 'OPTIONAL') {
      throw new QueryDefinitionError(
        definition.name,
        'AUTHENTICATED_ONLY and OPTIONAL tenant binding are reserved for kernel diagnostics',
      );
    }
    return this.#add(definition);
  }

  /** Registers a kernel query such as `getSystemStatus`. */
  registerKernel(definition: AnyQueryDefinition): this {
    return this.#add(definition);
  }

  seal(): this {
    this.#sealed = true;
    return this;
  }

  get sealed(): boolean {
    return this.#sealed;
  }

  get(name: string): AnyQueryDefinition | undefined {
    return this.#definitions.get(name);
  }

  /** Query names in code-unit order. */
  names(): readonly string[] {
    return Object.freeze([...this.#definitions.keys()].sort());
  }

  #add(definition: AnyQueryDefinition): this {
    if (this.#sealed) throw new QueryDefinitionError(definition.name, 'the registry is sealed');
    if (!Object.isFrozen(definition)) {
      throw new QueryDefinitionError(definition.name, 'use defineQuery() to declare queries');
    }
    if (this.#definitions.has(definition.name)) {
      throw new QueryDefinitionError(definition.name, 'is already registered');
    }
    this.#definitions.set(definition.name, definition);
    return this;
  }
}
