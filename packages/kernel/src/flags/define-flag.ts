import {
  FLAG_KEY_MAX_LENGTH,
  FLAG_KEY_PATTERN,
  FLAG_VARIANT_PATTERN,
  MAX_FLAG_VARIANTS,
  parseInstant,
} from '@procedureos/contracts';
import type { FlagType, FlagValue, Instant } from '@procedureos/contracts';

/** Owning spec of a flag, e.g. `S09`. */
const OWNER_PATTERN = /^S\d{2}$/;
const MAX_DESCRIPTION_LENGTH = 500;
/** C0/C1 controls and DEL: descriptions are shown to tenant admins as plain text. */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

type CommonSpec = {
  /** `^pos\.[a-z0-9]+(\.[a-zA-Z0-9]+)+$`, e.g. `pos.designer.aiDrafts`. */
  readonly key: string;
  /** Owning spec, e.g. `S09`. */
  readonly owner: string;
  /** What the flag turns on, for tenant admins (`listFeatureFlags`); at most 500 characters. */
  readonly description: string;
  /**
   * When the rollout ends: from then on the flag evaluates to its default whatever is stored, and
   * each evaluation counts `pos_flag_expired_total{key}` until the flag is removed from code.
   */
  readonly expiresAt?: Instant;
};

/** A flag that turns a feature on or off; commands and queries may be gated by one (S6). */
export type BooleanFlagSpec = CommonSpec & {
  readonly type: 'boolean';
  readonly default: boolean;
};

/** A flag that selects one of several named behaviours. */
export type VariantFlagSpec = CommonSpec & {
  readonly type: 'variant';
  /** 1 to 16 distinct names, `^[a-z][a-zA-Z0-9_-]{0,63}$`. */
  readonly variants: readonly string[];
  /** One of `variants`. */
  readonly default: string;
};

/** What a module declares (S02-DR-110); {@link defineFlag} validates it. */
export type FlagSpec = BooleanFlagSpec | VariantFlagSpec;

/** A validated flag. Frozen. */
export type FlagDefinition = {
  readonly key: string;
  readonly type: FlagType;
  /** The value when neither the tenant nor the global row sets one. */
  readonly default: FlagValue;
  /** The variants of a variant flag; empty for a boolean flag. */
  readonly variants: readonly string[];
  readonly owner: string;
  readonly description: string;
  readonly expiresAt: Instant | undefined;
};

/** A flag definition is invalid; raised while composing the process, never per request. */
export class FlagDefinitionError extends Error {
  readonly key: string;

  constructor(key: string, problem: string) {
    super(`flag ${key}: ${problem}`);
    this.name = 'FlagDefinitionError';
    this.key = key;
  }
}

function checkVariants(fail: (problem: string) => FlagDefinitionError, spec: VariantFlagSpec) {
  const { variants } = spec;
  if (!(variants.length >= 1 && variants.length <= MAX_FLAG_VARIANTS)) {
    throw fail(`variants must list 1 to ${String(MAX_FLAG_VARIANTS)} names`);
  }
  if (!variants.every((v) => typeof v === 'string' && FLAG_VARIANT_PATTERN.test(v))) {
    throw fail('variant names must match ^[a-z][a-zA-Z0-9_-]{0,63}$');
  }
  if (new Set(variants).size !== variants.length) throw fail('variants has duplicates');
  if (typeof spec.default !== 'string' || !variants.includes(spec.default)) {
    throw fail('default must be one of the variants');
  }
  return Object.freeze([...variants]);
}

/**
 * Declares a flag once (S02-DR-110): its key, type, default and owner. Register it with the
 * process's {@link FlagRegistry}; a command or query names a boolean flag in `flag` to be gated by
 * it. Throws {@link FlagDefinitionError}.
 */
export function defineFlag(spec: FlagSpec): FlagDefinition {
  const { key } = spec;
  const fail = (problem: string) => new FlagDefinitionError(key, problem);
  if (typeof key !== 'string' || key.length > FLAG_KEY_MAX_LENGTH || !FLAG_KEY_PATTERN.test(key)) {
    throw fail('key must match ^pos\\.[a-z0-9]+(\\.[a-zA-Z0-9]+)+$ (at most 128 characters)');
  }
  if (typeof spec.owner !== 'string' || !OWNER_PATTERN.test(spec.owner)) {
    throw fail('owner must be a spec, e.g. S09');
  }
  const { description } = spec;
  if (
    typeof description !== 'string' ||
    description.trim().length === 0 ||
    description.length > MAX_DESCRIPTION_LENGTH ||
    CONTROL.test(description)
  ) {
    throw fail('description must be 1 to 500 characters without control characters');
  }
  if (spec.expiresAt !== undefined && !parseInstant(spec.expiresAt).ok) {
    throw fail('expiresAt must be an instant');
  }

  let defaultValue: FlagValue;
  let variants: readonly string[];
  switch (spec.type) {
    case 'boolean':
      if (typeof spec.default !== 'boolean') throw fail('default must be a boolean');
      defaultValue = Object.freeze({ type: 'boolean', enabled: spec.default });
      variants = Object.freeze([]);
      break;
    case 'variant':
      variants = checkVariants(fail, spec);
      defaultValue = Object.freeze({ type: 'variant', variant: spec.default });
      break;
    default:
      throw fail('type must be boolean or variant');
  }

  return Object.freeze({
    key,
    type: spec.type,
    default: defaultValue,
    variants,
    owner: spec.owner,
    description,
    expiresAt: spec.expiresAt,
  });
}

/**
 * Every flag the process knows (S02-DR-110). Filled while composing the process, then sealed.
 * `setFeatureFlag` refuses keys it does not hold (`UNKNOWN_FLAG`), and composition refuses
 * commands and queries gated by a flag it does not hold.
 */
export class FlagRegistry {
  readonly #definitions = new Map<string, FlagDefinition>();
  #sealed = false;

  register(definition: FlagDefinition): this {
    if (this.#sealed) throw new FlagDefinitionError(definition.key, 'the registry is sealed');
    if (!Object.isFrozen(definition)) {
      throw new FlagDefinitionError(definition.key, 'use defineFlag() to declare flags');
    }
    if (this.#definitions.has(definition.key)) {
      throw new FlagDefinitionError(definition.key, 'is already registered');
    }
    this.#definitions.set(definition.key, definition);
    return this;
  }

  /** Ends registration; called once composition is complete. */
  seal(): this {
    this.#sealed = true;
    return this;
  }

  get sealed(): boolean {
    return this.#sealed;
  }

  get(key: string): FlagDefinition | undefined {
    return this.#definitions.get(key);
  }

  /** Every definition, by key in code-unit order. */
  list(): readonly FlagDefinition[] {
    const sorted = [...this.#definitions.values()].sort((a, b) => (a.key < b.key ? -1 : 1));
    return Object.freeze(sorted);
  }
}
