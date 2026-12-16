import { CommandRejected, SOURCE_EVENTS, buildEventRegistry } from '@procedureos/contracts';
import type {
  CommandEnvelope,
  Instant,
  TenantId,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import {
  AggregateLockRegistry,
  AuditPayloadRegistry,
  CommandBus,
  CommandRegistry,
  CursorCodec,
  KernelAuditWriter,
  KernelJobScheduler,
  KernelOutboxWriter,
  QueryBus,
  QueryRegistry,
  Secret,
  TaskRegistry,
  UlidGenerator,
} from '@procedureos/kernel';
import type { CommandOutcome, CursorKey } from '@procedureos/kernel';
import {
  FakeAuthorizationService,
  FakeFlagReader,
  FixedClock,
  createTestDatabase,
  trustedContext,
} from '@procedureos/kernel/testing';
import type { TestDatabase, TestPostgres } from '@procedureos/kernel/testing';
import { FakeConfluenceSource } from '../../../src/modules/source/__tests__/fakes/fake-confluence.js';
import { ContentAddressedSnapshotStore } from '../../../src/modules/source/adapters/snapshot-blob.store.js';
import { importSourceCommand } from '../../../src/modules/source/app/commands/import-source.js';
import { refreshSourceCommand } from '../../../src/modules/source/app/commands/refresh-source.js';
import { sourceQueries } from '../../../src/modules/source/app/queries/source-queries.js';
import { ViewerAccessService } from '../../../src/modules/source/app/viewer-access.js';
import { PgObjectStore } from '../../../src/modules/source/infra/pg-object-store.js';
import { sourceLock } from '../../../src/modules/source/infra/source-repository.js';

export const SITE_URL = 'https://your-site.atlassian.net';
export const NOW = '2026-12-16T09:00:00.000Z' as Instant;
export const ids = new UlidGenerator();

/**
 * The source module's commands and queries over the kernel buses and a migrated database, with
 * the fake Confluence port, the Postgres blob store and a fake authorization service that grants
 * `source.import` and `procedure.read` unless a test denies them.
 */
export type SourceHarness = {
  readonly tdb: TestDatabase;
  readonly clock: FixedClock;
  readonly confluence: FakeConfluenceSource;
  readonly authz: FakeAuthorizationService;
  readonly integrityFailures: string[];
  /** The tenant's recorded site URL, per tenant; absent → `null`. */
  readonly sites: Map<string, string>;
  readonly commands: CommandBus;
  readonly queries: QueryBus;
  run(
    ctx: TrustedContext,
    payload: Record<string, unknown>,
    command?: 'importSource' | 'refreshSource',
  ): Promise<CommandOutcome>;
  query(
    ctx: TrustedContext,
    name: string,
    params: Record<string, unknown>,
    page?: { readonly limit?: number; readonly cursor?: string },
  ): Promise<unknown>;
  provisionTenant(cloudId: string): Promise<TenantId>;
  stop(): Promise<void>;
};

async function provision(postgres: TestPostgres, cloudId: string): Promise<TenantId> {
  const [row] = await postgres.sql<{ tenant_id: TenantId }>(
    `SELECT tenant_id FROM tenancy.provision_tenant($1, $2, 'development', 'aws:us-west-2', NULL,
       $3, $4, $5, 'CONFLUENCE', 'ari:cloud:ecosystem::app/pos', 'env-1', '1.0.0', NULL,
       'FIRST_INVOCATION')`,
    [
      ids.next('tnt'),
      cloudId,
      ids.next('ins'),
      `installation-${cloudId}`,
      `ari:cloud:confluence::site/${cloudId}`,
    ],
    'pos_app',
  );
  if (row === undefined) throw new Error('provision_tenant returned no row');
  return row.tenant_id;
}

let keys = 0;

export function userContext(
  tenantId: TenantId,
  overrides: Partial<TrustedContext> = {},
): TrustedContext {
  return trustedContext({
    tenantId,
    principal: { type: 'USER', accountId: '557058:quality-engineer' },
    correlationId: ids.next('cor'),
    receivedAt: NOW,
    ...overrides,
  });
}

/**
 * Starts the harness. The viewer re-check asks Confluence on every read (no 60 s cache), so a
 * test can change a page's readability between reads.
 */
export async function startSourceHarness(
  confluence: FakeConfluenceSource = new FakeConfluenceSource([], () => NOW),
): Promise<SourceHarness> {
  const tdb = await createTestDatabase();
  const clock = new FixedClock(NOW);
  const authz = new FakeAuthorizationService()
    .allow('source.import')
    .allow('source.refresh')
    .allow('procedure.read');
  const flags = new FakeFlagReader();
  const integrityFailures: string[] = [];
  const sites = new Map<string, string>();
  const payloads = new AuditPayloadRegistry();
  const blobs = (tx: Tx) =>
    new ContentAddressedSnapshotStore(new PgObjectStore(tx), {
      inc: ({ kind }) => integrityFailures.push(kind),
    });
  const importDeps = {
    confluence,
    blobs,
    sites: {
      siteUrl: (_tx: Tx, tenantId: TenantId) => Promise.resolve(sites.get(tenantId) ?? null),
    },
    payloads,
  };
  const registry = new CommandRegistry()
    .register(importSourceCommand(importDeps))
    .register(refreshSourceCommand(importDeps))
    .seal();
  const locks = new AggregateLockRegistry();
  locks.register(sourceLock);
  const events = buildEventRegistry([CommandRejected, ...SOURCE_EVENTS]);
  const audit = new KernelAuditWriter({ clock, ids, payloads, strictPayloads: true });
  const commands = new CommandBus({
    registry,
    db: tdb.db,
    flags,
    authz,
    locks,
    audit,
    outbox: new KernelOutboxWriter({ ids, events }),
    events,
    jobs: new KernelJobScheduler({ tasks: new TaskRegistry().seal(), ids }),
    clock,
    ids,
    pseudonymSalt: new Secret(new Uint8Array(32).fill(7)),
    hooks: {},
  });
  const queryRegistry = new QueryRegistry();
  const viewer = new ViewerAccessService(confluence, { ttlMs: 0 });
  for (const definition of sourceQueries({ viewer, blobs })) queryRegistry.register(definition);
  queryRegistry.seal();
  const cursorKey: CursorKey = { kid: 'k1', key: new Uint8Array(32).fill(3) };
  const queries = new QueryBus({
    registry: queryRegistry,
    db: tdb.db,
    flags,
    authz,
    cursors: new CursorCodec(new Secret<readonly CursorKey[]>([cursorKey]), clock),
    audit,
    clock,
  });

  return {
    tdb,
    clock,
    confluence,
    authz,
    integrityFailures,
    sites,
    commands,
    queries,
    run(ctx, payload, command = 'importSource') {
      keys += 1;
      const envelope: CommandEnvelope = {
        command,
        schemaVersion: '1',
        commandId: ids.next('cor').slice(4),
        idempotencyKey: `source-key-${String(keys).padStart(6, '0')}`,
        payload,
      };
      return commands.dispatch(ctx, envelope);
    },
    async query(ctx, name, params, page) {
      const response = await queries.execute({
        routeName: name,
        body: {
          query: name,
          schemaVersion: '1',
          params,
          ...(page === undefined ? {} : { page }),
        },
        ctx,
      });
      return response.result;
    },
    async provisionTenant(cloudId) {
      const tenantId = await provision(tdb.postgres, cloudId);
      sites.set(tenantId, SITE_URL);
      return tenantId;
    },
    stop: () => tdb.stop(),
  };
}
