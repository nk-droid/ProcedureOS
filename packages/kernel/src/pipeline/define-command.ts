import {
  CONTROLLED_PERMISSIONS,
  OPERATION_NAME_PATTERN,
  PRINCIPAL_TYPES,
  SURFACES,
} from '@procedureos/contracts';
import type {
  AuditRefs,
  PermissionKey,
  PrincipalType,
  Surface,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import { z } from 'zod';
import { DEFAULT_STATEMENT_TIMEOUT_MS, MAX_STATEMENT_TIMEOUT_MS } from '../db/tx.js';
import type { Isolation } from '../db/tx.js';
import { FLAG_KEY_PATTERN } from '../flags/snapshot.js';
import type { HandlerContext, HandlerResult } from './handler-context.js';
import {
  checkIdentityAllowList,
  checkInteger,
  checkPermission,
  checkReadPermission,
  isAuthenticatedOnly,
  isStrictObject,
  uniqueSubset,
} from './definition-checks.js';
import type {
  CommandPermission,
  DefinitionFailure,
  ResolvedResource,
  StrictPayload,
} from './definition-checks.js';
import type { ClientIdentityField } from './identity-fields.js';

export { AUTHENTICATED_ONLY, isAuthenticatedOnly } from './definition-checks.js';
export type {
  AuthenticatedOnly,
  CommandPermission,
  ResolvedResource,
  StrictPayload,
} from './definition-checks.js';

export const IDEMPOTENCY_RETENTIONS = ['P7D', 'PERMANENT'] as const;
export type IdempotencyRetention = (typeof IDEMPOTENCY_RETENTIONS)[number];

export const MIN_COMMAND_BODY_BYTES = 1024;
export const MAX_COMMAND_BODY_BYTES = 2 * 1024 * 1024;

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
  /**
   * Schema for the `COMMAND` audit payload, registered as `<name>@1` (≤ 8 KiB). The validated
   * command payload is parsed through it, so only the fields it declares are audited.
   */
  readonly auditPayload?: z.ZodType;
  /**
   * S8: the command's target, read-only within the transaction; `null` → `NOT_FOUND`. Without it
   * the command is authorized against the tenant.
   */
  resource?(tx: Tx, payload: z.output<P>, ctx: TrustedContext): Promise<ResolvedResource | null>;
  /** Execution, procedure and subject refs of the `COMMAND` audit row (AUD-003). */
  auditRefs?(payload: z.output<P>, result: R): AuditRefs;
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
  auditRefs?(payload: z.output<P>, result: R): AuditRefs;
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

const ISOLATIONS: readonly string[] = ['READ_COMMITTED', 'SERIALIZABLE'] satisfies Isolation[];

/**
 * Declares a command once (S02-DR-028): its schema, permission and principal policy drive routing,
 * validation, authorization, OpenAPI and coverage tests. Throws {@link CommandDefinitionError}.
 */
export function defineCommand<P extends StrictPayload, R>(
  spec: CommandSpec<P, R>,
): CommandDefinition<P, R> {
  const name = spec.name;
  const fail: DefinitionFailure = (problem) => new CommandDefinitionError(name, problem);
  if (typeof name !== 'string' || !OPERATION_NAME_PATTERN.test(name)) {
    throw fail('name must be lowerCamel (2 to 64 characters)');
  }
  if (!isStrictObject(spec.payload)) throw fail('payload must be a strict object schema');
  if (!(spec.result instanceof z.ZodType)) throw fail('result must be a Zod schema');
  if (typeof spec.handler !== 'function') throw fail('handler must be a function');

  const permission = checkPermission(fail, spec.permission);
  const readPermission = checkReadPermission(fail, spec.readPermission);

  const controlled =
    spec.controlled === true ||
    (!isAuthenticatedOnly(permission) && CONTROLLED_PERMISSIONS.includes(permission));
  const allowedPrincipals = uniqueSubset(
    fail,
    'allowedPrincipals',
    spec.allowedPrincipals ?? ['USER'],
    PRINCIPAL_TYPES,
  );
  if (controlled) {
    if (allowedPrincipals.length !== 1 || allowedPrincipals[0] !== 'USER') {
      throw fail('a controlled command allows only USER principals');
    }
    if (isAuthenticatedOnly(permission)) throw fail('a controlled command needs a permission');
  }
  const allowedSurfaces =
    spec.allowedSurfaces === undefined
      ? undefined
      : uniqueSubset(fail, 'allowedSurfaces', spec.allowedSurfaces, SURFACES);

  const timeoutMs = spec.timeoutMs ?? DEFAULT_STATEMENT_TIMEOUT_MS;
  checkInteger(fail, 'timeoutMs', timeoutMs, 1, MAX_STATEMENT_TIMEOUT_MS);
  if (spec.maxBodyBytes !== undefined) {
    checkInteger(
      fail,
      'maxBodyBytes',
      spec.maxBodyBytes,
      MIN_COMMAND_BODY_BYTES,
      MAX_COMMAND_BODY_BYTES,
    );
  }
  if (spec.flag !== undefined && !FLAG_KEY_PATTERN.test(spec.flag))
    throw fail('flag must be a flag key');
  const isolation = spec.isolation ?? 'READ_COMMITTED';
  if (!ISOLATIONS.includes(isolation))
    throw fail('isolation must be READ_COMMITTED or SERIALIZABLE');
  const idempotencyRetention = spec.idempotencyRetention ?? 'P7D';
  if (!IDEMPOTENCY_RETENTIONS.includes(idempotencyRetention)) {
    throw fail('idempotencyRetention must be P7D or PERMANENT');
  }

  const allowList = checkIdentityAllowList(
    fail,
    spec.identityFieldAllowList ?? [],
    spec.payload,
    'payload',
  );
  if (spec.auditPayload !== undefined && !(spec.auditPayload instanceof z.ZodType)) {
    throw fail('auditPayload must be a Zod schema');
  }
  if (spec.resource !== undefined && typeof spec.resource !== 'function') {
    throw fail('resource must be a function');
  }
  if (spec.auditRefs !== undefined && typeof spec.auditRefs !== 'function') {
    throw fail('auditRefs must be a function');
  }

  const handler = spec.handler.bind(spec);
  return Object.freeze({
    name,
    payload: spec.payload,
    result: spec.result,
    permission,
    readPermission,
    allowedPrincipals,
    allowedSurfaces,
    controlled,
    requireExpected: spec.requireExpected === true,
    isolation,
    timeoutMs,
    maxBodyBytes: spec.maxBodyBytes,
    flag: spec.flag,
    identityFieldAllowList: allowList,
    idempotencyRetention,
    auditPayload: spec.auditPayload,
    ...(spec.resource === undefined ? {} : { resource: spec.resource.bind(spec) }),
    ...(spec.auditRefs === undefined ? {} : { auditRefs: spec.auditRefs.bind(spec) }),
    handler,
  });
}
