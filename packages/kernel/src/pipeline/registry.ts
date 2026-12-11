import type { PrincipalType, Surface } from '@procedureos/contracts';
import type { z } from 'zod';
import { CommandDefinitionError, isAuthenticatedOnly } from './define-command.js';
import type { CommandDefinition, IdempotencyRetention, StrictPayload } from './define-command.js';

/** Any registered command. */
export type AnyCommandDefinition = CommandDefinition;

/** Read-only view of one command for OpenAPI generation and coverage tests (S01, S02-DR-028). */
export type CommandDescriptor = {
  readonly name: string;
  readonly permission: string;
  readonly readPermission: string | undefined;
  readonly allowedPrincipals: readonly PrincipalType[];
  readonly allowedSurfaces: readonly Surface[] | undefined;
  readonly controlled: boolean;
  readonly requireExpected: boolean;
  readonly flag: string | undefined;
  readonly maxBodyBytes: number | undefined;
  readonly idempotencyRetention: IdempotencyRetention;
  readonly payload: StrictPayload;
  readonly result: z.ZodType;
};

/**
 * Every command the process serves (S02-DR-028). Filled while composing the process, then sealed;
 * routing looks commands up by name. `AUTHENTICATED_ONLY` is accepted from the kernel only.
 */
export class CommandRegistry {
  readonly #definitions = new Map<string, AnyCommandDefinition>();
  #sealed = false;

  /** Registers a module command; it must name a permission. */
  register(definition: AnyCommandDefinition): this {
    if (isAuthenticatedOnly(definition.permission)) {
      throw new CommandDefinitionError(
        definition.name,
        'AUTHENTICATED_ONLY is reserved for kernel diagnostics',
      );
    }
    return this.#add(definition);
  }

  /** Registers a kernel command; kernel diagnostics may be `AUTHENTICATED_ONLY`. */
  registerKernel(definition: AnyCommandDefinition): this {
    return this.#add(definition);
  }

  /** Ends registration; called once composition is complete. */
  seal(): this {
    this.#sealed = true;
    return this;
  }

  get sealed(): boolean {
    return this.#sealed;
  }

  get(name: string): AnyCommandDefinition | undefined {
    return this.#definitions.get(name);
  }

  /** Command names in code-unit order. */
  names(): readonly string[] {
    return Object.freeze([...this.#definitions.keys()].sort());
  }

  describe(): readonly CommandDescriptor[] {
    const sorted = [...this.#definitions.values()].sort((a, b) => (a.name < b.name ? -1 : 1));
    return Object.freeze(
      sorted.map((d) =>
        Object.freeze({
          name: d.name,
          permission: isAuthenticatedOnly(d.permission) ? 'AUTHENTICATED_ONLY' : d.permission,
          readPermission: d.readPermission,
          allowedPrincipals: d.allowedPrincipals,
          allowedSurfaces: d.allowedSurfaces,
          controlled: d.controlled,
          requireExpected: d.requireExpected,
          flag: d.flag,
          maxBodyBytes: d.maxBodyBytes,
          idempotencyRetention: d.idempotencyRetention,
          payload: d.payload,
          result: d.result,
        }),
      ),
    );
  }

  #add(definition: AnyCommandDefinition): this {
    if (this.#sealed) {
      throw new CommandDefinitionError(definition.name, 'the registry is sealed');
    }
    if (!Object.isFrozen(definition)) {
      throw new CommandDefinitionError(definition.name, 'use defineCommand() to declare commands');
    }
    if (this.#definitions.has(definition.name)) {
      throw new CommandDefinitionError(definition.name, 'is already registered');
    }
    this.#definitions.set(definition.name, definition);
    return this;
  }
}
