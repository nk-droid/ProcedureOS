import { CommandRejected, PRINCIPAL_TYPES, buildEventRegistry } from '@procedureos/contracts';
import type { FlagValue, Instant } from '@procedureos/contracts';
import { it } from 'vitest';
import { z } from 'zod';
import { AuditPayloadRegistry } from '../../../src/audit/payload-registry.js';
import { KernelAuditWriter } from '../../../src/audit/writer.js';
import { Secret } from '../../../src/config/secret.js';
import { AggregateLockRegistry } from '../../../src/db/aggregate-locks.js';
import { txClient } from '../../../src/db/tx.js';
import { FlagRegistry, defineFlag } from '../../../src/flags/define-flag.js';
import { setFeatureFlagCommand } from '../../../src/flags/set-feature-flag.js';
import { featureFlagLock } from '../../../src/flags/store.js';
import { UlidGenerator } from '../../../src/ids/ulid-generator.js';
import { TaskRegistry } from '../../../src/jobs/define-task.js';
import { KernelJobScheduler } from '../../../src/jobs/scheduler.js';
import { KernelOutboxWriter } from '../../../src/outbox/writer.js';
import { AUTHENTICATED_ONLY, defineCommand } from '../../../src/pipeline/define-command.js';
import { FixedClock } from '../../../src/testing/clock.js';
import type { TestDatabase } from '../../../src/testing/db.js';
import type {
  StageMatrixBusParts,
  StageMatrixCase,
  StageMatrixSubject,
} from '../../../src/testing/stage-matrix.js';

/** Subjects of the stage-matrix, idempotency and audit-coverage suites (T02-023, T02-028). */
export const NOW = '2026-12-11T10:00:00.000Z' as Instant;
export const ids = new UlidGenerator();
export const REASON = 'Pilot on line 4 this week';

/** Flags tenants may override in these suites. */
export const BOOLEAN_FLAG = 'pos.matrix.enabled';
export const LAYOUT_FLAG = 'pos.matrix.layout';
export const LAYOUTS = ['compact', 'two-column', 'wide'] as const;

export const flagRegistry = () =>
  new FlagRegistry()
    .register(
      defineFlag({
        key: BOOLEAN_FLAG,
        type: 'boolean',
        default: false,
        owner: 'S02',
        description: 'Stage-matrix boolean flag',
      }),
    )
    .register(
      defineFlag({
        key: LAYOUT_FLAG,
        type: 'variant',
        variants: LAYOUTS,
        default: 'compact',
        owner: 'S02',
        description: 'Stage-matrix variant flag',
      }),
    )
    .seal();

/** Tables of the synthetic subjects; tenant RLS and app DML like any module table. */
export const MATRIX_SQL = `
  CREATE TABLE public.it_matrix_items (
    id text PRIMARY KEY, tenant_id text NOT NULL, title text NOT NULL);
  SELECT kernel.apply_tenant_rls('public.it_matrix_items');
  SELECT kernel.apply_mutable('public.it_matrix_items');
  CREATE TABLE public.it_matrix_pings (
    id text PRIMARY KEY, tenant_id text NOT NULL, note text NOT NULL);
  SELECT kernel.apply_tenant_rls('public.it_matrix_pings');
  SELECT kernel.apply_mutable('public.it_matrix_pings');`;

/** The kernel's composition of one command: its own payload registry, writers and locks. */
export type KernelComposition = {
  readonly payloads: AuditPayloadRegistry;
  readonly bus: StageMatrixBusParts;
};

export function kernelComposition(): KernelComposition {
  const clock = new FixedClock(NOW);
  const payloads = new AuditPayloadRegistry();
  const events = buildEventRegistry([CommandRejected]);
  const locks = new AggregateLockRegistry();
  locks.register(featureFlagLock);
  return {
    payloads,
    bus: {
      audit: new KernelAuditWriter({ clock, ids, payloads, strictPayloads: true }),
      outbox: new KernelOutboxWriter({ ids, events }),
      events,
      jobs: new KernelJobScheduler({ tasks: new TaskRegistry().seal(), ids }),
      locks,
      clock,
      ids,
      pseudonymSalt: new Secret(new Uint8Array(32).fill(7)),
    },
  };
}

/** Seeds a tenant override of `key` at `revision` and returns its ID, as the superuser. */
export async function seedOverride(
  db: TestDatabase,
  tenantId: string,
  key: string,
  value: FlagValue,
  revision: number,
) {
  const id = ids.next('ffl');
  await db.postgres.sql(
    `INSERT INTO kernel.feature_flags (id, key, tenant_id, value, reason, updated_by, revision)
     VALUES ($1, $2, $3, $4, 'Seeded by the stage matrix', 'user:account-0001', $5)`,
    [id, key, tenantId, JSON.stringify(value), revision],
  );
  return id;
}

/** The request a world for `setFeatureFlag` is arranged for. */
export type FlagArrangement = Pick<StageMatrixSubject, 'arrange' | 'expectsRevisions'>;

/** An override of the layout flag at revision 2; the request switches it, naming that revision. */
const layoutOverride: FlagArrangement = {
  expectsRevisions: true,
  async arrange(world) {
    const compact: FlagValue = { type: 'variant', variant: 'compact' };
    const id = await seedOverride(world.db, world.tenantId, LAYOUT_FLAG, compact, 2);
    return {
      payload: { key: LAYOUT_FLAG, value: { type: 'variant', variant: 'wide' }, reason: REASON },
      expected: [{ aggregate: 'feature_flag', id, revision: 2 }],
      variant: {
        key: LAYOUT_FLAG,
        value: { type: 'variant', variant: 'two-column' },
        reason: REASON,
      },
    };
  },
};

/** `setFeatureFlag` as the kernel composes it (IF-05 reference command). */
export function setFeatureFlagSubject(
  db: () => TestDatabase,
  arrangement: FlagArrangement = layoutOverride,
): StageMatrixSubject {
  const { payloads, bus } = kernelComposition();
  return {
    definition: setFeatureFlagCommand({ flags: flagRegistry(), payloads }),
    get db() {
      return db();
    },
    bus,
    stateTables: ['kernel.feature_flags'],
    ...arrangement,
  };
}

export const GATE_FLAG = 'pos.matrix.gate';

/**
 * A module-style command behind a flag, resolving its target at S8 and concealing it behind
 * `procedure.read`: exercises the gated S6 path and read-permission concealment.
 */
export function gatedRenameSubject(db: () => TestDatabase): StageMatrixSubject {
  const { bus } = kernelComposition();
  return {
    definition: defineCommand({
      name: 'renameMatrixItem',
      payload: z.strictObject({ itemId: z.string().max(64), title: z.string().max(200) }),
      result: z.strictObject({ renamed: z.boolean() }),
      permission: 'procedure.author',
      readPermission: 'procedure.read',
      allowedPrincipals: ['USER', 'AGENT_ON_BEHALF_OF_USER'],
      flag: GATE_FLAG,
      async resource(tx, { itemId }) {
        const { rows } = await txClient(tx).query<{ id: string }>(
          'SELECT id FROM public.it_matrix_items WHERE id = $1',
          [itemId],
        );
        const row = rows[0];
        return row === undefined ? null : { ref: { kind: 'PROCEDURE', id: row.id } };
      },
      async handler(ctx, { itemId, title }) {
        await txClient(ctx.tx).query(
          'UPDATE public.it_matrix_items SET title = $3 WHERE tenant_id = $1 AND id = $2',
          [ctx.trusted.tenantId, itemId, title],
        );
        return { result: { renamed: true }, revisions: {} };
      },
    }),
    get db() {
      return db();
    },
    bus,
    stateTables: ['public.it_matrix_items'],
    async arrange(world) {
      const itemId = world.ids.next('prc');
      await world.db.postgres.sql(
        `INSERT INTO public.it_matrix_items (id, tenant_id, title) VALUES ($1, $2, 'Before')`,
        [itemId, world.tenantId],
      );
      return {
        payload: { itemId, title: 'After' },
        variant: { itemId, title: 'Something else' },
      };
    },
  };
}

/**
 * The edge cases of T02-023: an `AUTHENTICATED_ONLY` kernel diagnostic open to every principal and
 * surface, naming no `expected` aggregate. Deny, principal-policy, concealment and stale scenarios
 * do not apply and are reported as skipped with their marker.
 */
export function authenticatedOnlySubject(db: () => TestDatabase): StageMatrixSubject {
  const { bus } = kernelComposition();
  return {
    definition: defineCommand({
      name: 'recordMatrixPing',
      payload: z.strictObject({ note: z.string().max(200) }),
      result: z.strictObject({ pingId: z.string() }),
      permission: AUTHENTICATED_ONLY,
      allowedPrincipals: PRINCIPAL_TYPES,
      async handler(ctx, { note }) {
        const pingId = ctx.ids.next('run');
        await txClient(ctx.tx).query(
          'INSERT INTO public.it_matrix_pings (id, tenant_id, note) VALUES ($1, $2, $3)',
          [pingId, ctx.trusted.tenantId, note],
        );
        return { result: { pingId }, revisions: {} };
      },
    }),
    get db() {
      return db();
    },
    bus,
    stateTables: ['public.it_matrix_pings'],
    arrange: () => Promise.resolve({ payload: { note: 'Line 4 ping' } }),
  };
}

/** Registers each case as a test; one that does not apply is skipped with its marker. */
export function registerCases(
  cases: readonly Pick<StageMatrixCase, 'title' | 'notApplicable' | 'run'>[],
): void {
  for (const c of cases) {
    const marker = c.notApplicable === undefined ? '' : ` [not applicable: ${c.notApplicable}]`;
    it.skipIf(c.notApplicable !== undefined)(`${c.title}${marker}`, () => c.run());
  }
}
