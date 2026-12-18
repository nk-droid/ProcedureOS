import { createConfluenceClient } from '@procedureos/atlassian-gateway';
import type { ConfluenceCore } from '@procedureos/atlassian-gateway';
import type { Tx } from '@procedureos/contracts';
import type { MetricRecorder } from '../kernel/metrics.js';
import {
  ContentAddressedSnapshotStore,
  GatewayConfluenceSource,
  PgObjectStore,
  ViewerAccessService,
} from '../modules/source/index.js';
import type {
  ConfluenceSourcePort,
  ImportSourceDeps,
  SourceQueryDeps,
} from '../modules/source/index.js';
import { readTenantSiteUrl } from '../modules/tenancy/index.js';

/** What `importSource` needs besides the audit payload registry. */
export type SourceCommandDeps = Omit<ImportSourceDeps, 'payloads'>;

export type ComposedSource = {
  readonly commands: SourceCommandDeps;
  readonly queries: SourceQueryDeps;
};

/**
 * The source module (S04, IF-11) over the process's gateway core: Confluence reads as the user
 * through the S15 gateway, snapshot blobs in Postgres (migration 0022) until the shared object
 * store (IF-56) lands, the tenant's site from tenancy, and the viewer re-check with its 60 s
 * cache. Blob integrity failures count `pos_source_blob_integrity_failures_total`.
 */
export function composeSource(deps: {
  readonly core: ConfluenceCore;
  readonly metrics: MetricRecorder;
  /** Wraps the gateway port, as the sample workspace does (`ComposedSampleWorkspace.confluence`). */
  readonly confluence?: (live: ConfluenceSourcePort) => ConfluenceSourcePort;
}): ComposedSource {
  const gateway = new GatewayConfluenceSource({
    forImport: (call) => createConfluenceClient(deps.core, call),
    forMetadata: (call) => createConfluenceClient(deps.core, call),
  });
  const confluence = deps.confluence === undefined ? gateway : deps.confluence(gateway);
  const integrity = {
    inc: (labels: { readonly kind: 'raw' | 'norm' }) => {
      deps.metrics.record((m) => {
        m.pos_source_blob_integrity_failures_total.inc(labels);
      });
    },
  };
  const blobs = (tx: Tx) => new ContentAddressedSnapshotStore(new PgObjectStore(tx), integrity);
  return {
    commands: { confluence, blobs, sites: { siteUrl: readTenantSiteUrl } },
    queries: { viewer: new ViewerAccessService(confluence), blobs },
  };
}
