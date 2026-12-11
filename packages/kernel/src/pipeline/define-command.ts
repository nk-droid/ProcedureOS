import {
  CONTROLLED_PERMISSIONS,
  OPERATION_NAME_PATTERN,
  PRINCIPAL_TYPES,
  SURFACES,
  isPermissionKey,
} from '@procedureos/contracts';
import type {
  AuthzFacts,
  PermissionKey,
  PrincipalType,
  ResourceRef,
  Surface,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import { z } from 'zod';
import { DEFAULT_STATEMENT_TIMEOUT_MS, MAX_STATEMENT_TIMEOUT_MS } from '../db/tx.js';
import type { Isolation } from '../db/tx.js';
import { FLAG_KEY_PATTERN } from '../flags/snapshot.js';
import type { HandlerContext, HandlerResult } from './handler-context.js';
import { CLIENT_IDENTITY_FIELDS } from './identity-fields.js';
import type { ClientIdentityField } from './identity-fields.js';

/** No permission check beyond a verified caller; registry accepts it for kernel diagnostics only. */
export const AUTHENTICATED_ONLY = Object.freeze({ authorization: 'AUTHENTICATED_ONLY' } as const);
export type AuthenticatedOnly = typeof AUTHENTICATED_ONLY;

export type CommandPermission = PermissionKey | AuthenticatedOnly;

/** The target of a command, resolved at S8 for authorization (S02-DR-018). */
export type ResolvedResource = { readonly ref: ResourceRef; readonly facts?: AuthzFacts };

export const IDEMPOTENCY_RETENTIONS = ['P7D', 'PERMANENT'] as const;
export type IdempotencyRetention = (typeof IDEMPOTENCY_RETENTIONS)[number];

export const MIN_COMMAND_BODY_BYTES = 1024;
export const MAX_COMMAND_BODY_BYTES = 2 * 1024 * 1024;

/** Command payloads are strict objects: unknown keys fail with `UNRECOGNIZED_KEY` (S02-DR-013). */
export type StrictPayload = z.ZodObject<z.core.$ZodLooseShape, z.core.$strict>;

/** What a module declares (S02-DR-028); {@link defineCommand} validates it and applies defaults. */
export type CommandSpec<P extends StrictPayload, R> = {
  /** lowerCamel, unique; equals the contracts constant. */
  readonly name: string;
  readonly payload: P;
  /** Checked before the response is stored (≤ 64 KiB, S02-DR-044). */
  readonly result: z.ZodType<R>;
  readonly permission: CommandPermission;
  /** Without it, a denied caller learns the resource exists; with it denied too → `NOT_FOUND`. */
  readonly readPermission?: PermissionKey;
  /** Default `['USER']`. */
  readonly allowedPrincipals?: readonly PrincipalType[];
  readonly allowedSurfaces?: readonly Surface[];
  /**
   * A controlled business decision (S00 §7.4): only `USER` principals. Implied by a controlled
   * permission (S03-DR-034); set it for other decisions such as suspending a version.
   */
  readonly controlled?: boolean;
  /** The envelope must name the aggregates it changes in `expected`. */
  readonly requireExpected?: boolean;
  /** Default `READ_COMMITTED`. */
  readonly isolation?: Isolation;
  /** `statement_timeout`; default 5000, at most 30000. */
  readonly timeoutMs?: number;
  /** Body limit for this command; the server default applies when omitted (≤ 2 MiB). */
  readonly maxBodyBytes?: number;
  /** Boolean flag gating the command at S6 (S02-DR-016). */
  readonly flag?: string;
  /** Identity-named payload fields the schema declares; kept in the payload (S02-DR-008). */
  readonly identityFieldAllowList?: readonly ClientIdentityField[];
  /** Default `P7D`. */
  readonly idempotencyRetention?: IdempotencyRetention;
  /** Schema for the `COMMAND` audit payload, registered as `<name>@1` (≤ 8 KiB). */
  readonly auditPayload?: z.ZodType;
  /**
   * S8: the command's target, read-only within the transaction; `null` → `NOT_FOUND`. Without it
   * the command is authorized against the tenant.
   */
  resource?(tx: Tx, payload: z.output<P>, ctx: TrustedContext): Promise<ResolvedResource | null>;
  handler(ctx: HandlerContext, payload: z.output<P>): Promise<HandlerResult<R>>;
};

/** A validated command with defaults applied. Frozen. */
export type CommandDefinition<P extends StrictPayload = StrictPayload, R = unknown> = {
  readonly name: string;
  readonly payload: P;
  readonly result: z.ZodType<R>;
  readonly permission: CommandPermission;
  readonly readPermission: PermissionKey | undefined;
  readonly allowedPrincipals: readonly PrincipalType[];
  readonly allowedSurfaces: readonly Surface[] | undefined;
  readonly controlled: boolean;
  readonly requireExpected: boolean;
  readonly isolation: Isolation;
  readonly timeoutMs: number;
  readonly maxBodyBytes: number | undefined;
  readonly flag: string | undefined;
  readonly identityFieldAllowList: readonly ClientIdentityField[];
  readonly idempotencyRetention: IdempotencyRetention;
  readonly auditPayload: z.ZodType | undefined;
  resource?(tx: Tx, payload: z.output<P>, ctx: TrustedContext): Promise<ResolvedResource | null>;
  handler(ctx: HandlerContext, payload: z.output<P>): Promise<HandlerResult<R>>;
};

/** A command definition is invalid; raised while composing the process, never per request. */
export class CommandDefinitionError extends Error {
  readonly command: string;

  constructor(command: string, problem: string) {
    super(`command ${command}: ${problem}`);
    this.name = 'CommandDefinitionError';
    this.command = command;
  }
}

export function isAuthenticatedOnly(
  permission: CommandPermission,
): permission is AuthenticatedOnly {
  return typeof permission === 'object';
}

const IDENTITY_FIELDS = new Set<string>(CLIENT_IDENTITY_FIELDS);
const ISOLATIONS: readonly string[] = ['READ_COMMITTED', 'SERIALIZABLE'] satisfies Isolation[];

function isStrictObject(schema: unknown): boolean {
  return schema instanceof z.ZodObject && schema.def.catchall?._zod.def.type === 'never';
}

function uniqueSubset<T extends string>(
  name: string,
  field: string,
  values: readonly T[],
  allowed: readonly string[],
): readonly T[] {
  if (values.length === 0) throw new CommandDefinitionError(name, `${field} must not be empty`);
  if (new Set(values).size !== values.length) {
    throw new CommandDefinitionError(name, `${field} has duplicates`);
  }
  const unknown = values.filter((v) => !allowed.includes(v));
  if (unknown.length > 0) {
    throw new CommandDefinitionError(name, `${field} has unknown values ${unknown.join(', ')}`);
  }
  return Object.freeze([...values]);
}

function checkInteger(name: string, field: string, value: number, min: number, max: number): void {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new CommandDefinitionError(
      name,
      `${field} must be an integer from ${String(min)} to ${String(max)}`,
    );
  }
}

function checkPermission(name: string, permission: unknown): CommandPermission {
  if (typeof permission === 'string' && isPermissionKey(permission)) return permission;
  if (
    typeof permission === 'object' &&
    permission !== null &&
    Object.keys(permission).length === 1 &&
    (permission as { authorization?: unknown }).authorization === 'AUTHENTICATED_ONLY'
  ) {
    return AUTHENTICATED_ONLY;
  }
  throw new CommandDefinitionError(
    name,
    'permission must be a catalog permission key or AUTHENTICATED_ONLY',
  );
}

/**
 * Declares a command once (S02-DR-028): its schema, permission and principal policy drive routing,
 * validation, authorization, OpenAPI and coverage tests. Throws {@link CommandDefinitionError}.
 */
export function defineCommand<P extends StrictPayload, R>(
  spec: CommandSpec<P, R>,
): CommandDefinition<P, R> {
  const name = spec.name;
  if (typeof name !== 'string' || !OPERATION_NAME_PATTERN.test(name)) {
    throw new CommandDefinitionError(name, 'name must be lowerCamel (2 to 64 characters)');
  }
  if (!isStrictObject(spec.payload)) {
    throw new CommandDefinitionError(name, 'payload must be a strict object schema');
  }
  if (!(spec.result instanceof z.ZodType)) {
    throw new CommandDefinitionError(name, 'result must be a Zod schema');
  }
  if (typeof spec.handler !== 'function') {
    throw new CommandDefinitionError(name, 'handler must be a function');
  }

  const permission = checkPermission(name, spec.permission);
  if (spec.readPermission !== undefined && !isPermissionKey(spec.readPermission)) {
    throw new CommandDefinitionError(name, 'readPermission must be a catalog permission key');
  }

  const controlled =
    spec.controlled === true ||
    (!isAuthenticatedOnly(permission) && CONTROLLED_PERMISSIONS.includes(permission));
  const allowedPrincipals = uniqueSubset(
    name,
    'allowedPrincipals',
    spec.allowedPrincipals ?? ['USER'],
    PRINCIPAL_TYPES,
  );
  if (controlled) {
    if (allowedPrincipals.length !== 1 || allowedPrincipals[0] !== 'USER') {
      throw new CommandDefinitionError(name, 'a controlled command allows only USER principals');
    }
    if (isAuthenticatedOnly(permission)) {
      throw new CommandDefinitionError(name, 'a controlled command needs a permission');
    }
  }
  const allowedSurfaces =
    spec.allowedSurfaces === undefined
      ? undefined
      : uniqueSubset(name, 'allowedSurfaces', spec.allowedSurfaces, SURFACES);

  const timeoutMs = spec.timeoutMs ?? DEFAULT_STATEMENT_TIMEOUT_MS;
  checkInteger(name, 'timeoutMs', timeoutMs, 1, MAX_STATEMENT_TIMEOUT_MS);
  if (spec.maxBodyBytes !== undefined) {
    checkInteger(
      name,
      'maxBodyBytes',
      spec.maxBodyBytes,
      MIN_COMMAND_BODY_BYTES,
      MAX_COMMAND_BODY_BYTES,
    );
  }
  if (spec.flag !== undefined && !FLAG_KEY_PATTERN.test(spec.flag)) {
    throw new CommandDefinitionError(name, 'flag must be a flag key');
  }
  const isolation = spec.isolation ?? 'READ_COMMITTED';
  if (!ISOLATIONS.includes(isolation)) {
    throw new CommandDefinitionError(name, 'isolation must be READ_COMMITTED or SERIALIZABLE');
  }
  const idempotencyRetention = spec.idempotencyRetention ?? 'P7D';
  if (!IDEMPOTENCY_RETENTIONS.includes(idempotencyRetention)) {
    throw new CommandDefinitionError(name, 'idempotencyRetention must be P7D or PERMANENT');
  }

  const allowList = spec.identityFieldAllowList ?? [];
  for (const field of allowList) {
    if (!IDENTITY_FIELDS.has(field)) {
      throw new CommandDefinitionError(name, `identityFieldAllowList has unknown field ${field}`);
    }
    if (!Object.hasOwn(spec.payload.shape, field)) {
      throw new CommandDefinitionError(
        name,
        `identityFieldAllowList field ${field} is not in payload`,
      );
    }
  }
  if (spec.auditPayload !== undefined && !(spec.auditPayload instanceof z.ZodType)) {
    throw new CommandDefinitionError(name, 'auditPayload must be a Zod schema');
  }
  if (spec.resource !== undefined && typeof spec.resource !== 'function') {
    throw new CommandDefinitionError(name, 'resource must be a function');
  }

  const handler = spec.handler.bind(spec);
  return Object.freeze({
    name,
    payload: spec.payload,
    result: spec.result,
    permission,
    readPermission: spec.readPermission,
    allowedPrincipals,
    allowedSurfaces,
    controlled,
    requireExpected: spec.requireExpected === true,
    isolation,
    timeoutMs,
    maxBodyBytes: spec.maxBodyBytes,
    flag: spec.flag,
    identityFieldAllowList: Object.freeze([...allowList]),
    idempotencyRetention,
    auditPayload: spec.auditPayload,
    ...(spec.resource === undefined ? {} : { resource: spec.resource.bind(spec) }),
    handler,
  });
}
