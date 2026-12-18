import type { Clock, CommandEnvelope, TenantId, TrustedContext } from '@procedureos/contracts';
import { parseId } from '@procedureos/contracts';
import {
  AggregateLockRegistry,
  AuditPayloadRegistry,
  CommandRegistry,
  KernelAuditWriter,
  Secret,
  moduleDb,
} from '@procedureos/kernel';
import type { Database, UlidGenerator } from '@procedureos/kernel';
import { registerAdministrationCommands } from '../composition/administration.js';
import { composeCommands } from '../composition/commands.js';
import { composeFlags, flagDefinitions } from '../composition/flags.js';
import { composeAuthorization } from '../composition/iam.js';
import { composeTasks } from '../composition/tasks.js';
import { registerContextCommands } from '../modules/context/index.js';

/**
 * The demo seed runner (T19-029, PRG-DEC-02): sends the seed plan's steps through the real
 * command pipeline, in this process, against the database. Each step runs as the person it names
 * (authorization, SoD, audit and outbox all apply). No HTTP, no Forge and no Atlassian call: the
 * accounts must already be known to the tenant (each person opened ProcedureOS once), and the
 * directory answers from what it holds.
 */

/** The parts of a plan step the runner reads; `tools/seed`'s `SeedStep` satisfies it. */
export type SeedStepLike = {
  readonly id: string;
  readonly command: string;
  readonly payload: Record<string, unknown>;
  readonly actor: string;
  readonly idempotencyKey: string;
};

export type SeedOutcome = { readonly ok: boolean; readonly detail?: string };

export type SeedInvoker = {
  supports(command: string): boolean;
  invoke(step: SeedStepLike): Promise<SeedOutcome>;
};

export type SeedRunnerDeps = {
  readonly db: Database;
  readonly clock: Clock;
  readonly ids: UlidGenerator;
  /** Pseudonymizes principals in rejection events; any 32 bytes. */
  readonly pseudonymSalt?: Secret<Uint8Array>;
};

type TenantFacts = {
  cloudId: string;
  environment: TrustedContext['environment'];
  installationId: string;
};

type SeedTables = {
  tenants: { id: string; cloud_id: string; environment: TrustedContext['environment'] };
  tenant_installations: {
    tenant_id: string;
    installation_id: string;
    status: string;
    created_at: Date;
  };
};

/** Where the tenant is installed, read as the tenant (RLS) with a placeholder context. */
async function readTenant(deps: SeedRunnerDeps, tenantId: TenantId): Promise<TenantFacts> {
  const bootstrap = contextFor(
    tenantId,
    'seed',
    'seed-installation',
    'development',
    deps.clock,
    deps.ids,
  );
  return deps.db.withReadTx(bootstrap, async (tx) => {
    const db = moduleDb<SeedTables>(tx);
    const tenant = await db
      .selectFrom('tenants')
      .select(['cloud_id', 'environment'])
      .where('id', '=', tenantId)
      .executeTakeFirst();
    if (tenant === undefined) throw new Error(`tenant ${tenantId} does not exist`);
    const installation = await db
      .selectFrom('tenant_installations')
      .select('installation_id')
      .where('tenant_id', '=', tenantId)
      .where('status', '=', 'ACTIVE')
      .orderBy('created_at')
      .executeTakeFirst();
    if (installation === undefined)
      throw new Error(`tenant ${tenantId} has no active installation`);
    return {
      cloudId: tenant.cloud_id,
      environment: tenant.environment,
      installationId: installation.installation_id,
    };
  });
}

function contextFor(
  tenantId: TenantId,
  accountId: string,
  installationId: string,
  environment: TrustedContext['environment'],
  clock: Clock,
  ids: UlidGenerator,
  cloudId = 'seed',
): TrustedContext {
  return {
    tenantId,
    workspace: 'LIVE',
    installationId,
    cloudId,
    environment,
    principal: { type: 'USER', accountId },
    surface: 'UI_GLOBAL_PAGE',
    tokens: { user: false, app: false },
    correlationId: ids.next('cor'),
    locale: 'en-US',
    timezone: 'UTC',
    receivedAt: clock.now(),
  };
}

/** Composes the command bus the seed commands run on, with the process's own authorization. */
export async function createSeedInvoker(
  deps: SeedRunnerDeps,
  tenantIdValue: string,
): Promise<SeedInvoker> {
  const parsed = parseId(tenantIdValue, 'tnt');
  if (!parsed.ok) throw new Error(`tenantId is not a tenant ID (${parsed.reason})`);
  const tenantId = parsed.value;
  const tenant = await readTenant(deps, tenantId);
  const payloads = new AuditPayloadRegistry();
  const audit = new KernelAuditWriter({
    clock: deps.clock,
    ids: deps.ids,
    payloads,
    strictPayloads: true,
  });
  const registry = new CommandRegistry();
  const locks = new AggregateLockRegistry();
  const authorization = composeAuthorization({ db: deps.db, clock: deps.clock });
  registerAdministrationCommands(registry, locks, {
    directory: authorization.directory,
    clock: deps.clock,
    payloads,
  });
  registerContextCommands(registry).seal();
  const { tasks } = composeTasks({ db: deps.db, clock: deps.clock, ids: deps.ids, audit });
  const { bus } = composeCommands({
    registry,
    tasks,
    locks,
    db: deps.db,
    flags: composeFlags({
      definitions: flagDefinitions(),
      db: deps.db,
      clock: deps.clock,
    }).reader,
    // A role granted by one step must count in the next: a fresh policy cache per decision, so
    // the 5 s cache of a long-lived process never serves the policy from before the grant.
    authz: {
      authorize: (...args) =>
        composeAuthorization({ db: deps.db, clock: deps.clock }).authz.authorize(...args),
    },
    audit,
    clock: deps.clock,
    ids: deps.ids,
    pseudonymSalt: deps.pseudonymSalt ?? new Secret(new Uint8Array(32).fill(7)),
    hooks: {},
  });
  /** Mapping IDs that proposal steps produced, by the step's idempotency key. */
  const proposed = new Map<string, string>();

  return {
    supports: (command) => registry.get(command) !== undefined,
    async invoke(step) {
      const payload = { ...step.payload };
      const ref = payload['proposalRef'];
      if (typeof ref === 'string') {
        const mappingId = proposed.get(ref);
        if (mappingId === undefined) {
          return { ok: false, detail: `proposal ${ref} has no mapping ID yet` };
        }
        delete payload['proposalRef'];
        payload['mappingId'] = mappingId;
      }
      const envelope: CommandEnvelope = {
        command: step.command,
        schemaVersion: '1',
        commandId: deps.ids.next('cor').slice(4),
        idempotencyKey: step.idempotencyKey,
        payload,
      };
      const ctx = contextFor(
        tenantId,
        step.actor,
        tenant.installationId,
        tenant.environment,
        deps.clock,
        deps.ids,
        tenant.cloudId,
      );
      const outcome = await bus.dispatch(ctx, envelope);
      if (!outcome.ok) {
        const { rejection } = outcome;
        const reason = rejection.reason === undefined ? '' : `: ${rejection.reason}`;
        const fields = rejection.fieldErrors.map((e) => `${e.path} ${e.code}`).join(', ');
        return {
          ok: false,
          detail: `${rejection.code} at ${rejection.stage}${reason}${fields === '' ? '' : ` (${fields})`}`,
        };
      }
      const body = outcome.body as { result?: Record<string, unknown> };
      const mappingId = body.result?.['mappingId'];
      if (step.command === 'proposeSubjectMapping' && typeof mappingId === 'string') {
        proposed.set(step.idempotencyKey, mappingId);
      }
      return { ok: true, ...(outcome.replayed ? { detail: 'already done' } : {}) };
    },
  };
}
