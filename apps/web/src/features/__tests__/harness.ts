import type { TransportRequest } from '../../app/bridge/transport.js';
import { okResponse } from '../../test/transport.js';
import { ORG_ADMIN_CAPS, main, mountShell, unmountShell } from '../admin/__tests__/fixtures.js';
import type { Routes } from '../admin/__tests__/fixtures.js';

/** Shared helpers for the feature screen tests: the workspace shell over a fake transport. */
export { main, mountShell, unmountShell };
export type { Routes };

/** A 26-character ULID body from a readable seed (Crockford letters only). */
export const ulid = (seed: string): string => seed.padEnd(26, '0');
export const uid = <P extends string>(prefix: P, seed: string): `${P}_${string}` =>
  `${prefix}_${ulid(seed)}`;

export const page = (items: readonly unknown[], nextCursor?: string) =>
  okResponse({ items, ...(nextCursor === undefined ? {} : { nextCursor }) });

export const NOW = '2026-12-16T10:00:00.000Z';
export const HASH = `sha256:${'a'.repeat(64)}`;

export const baseRoutes = (routes: Routes): Routes => ({
  getMyCapabilities: ORG_ADMIN_CAPS,
  ...routes,
});

export const named = (requests: readonly TransportRequest[], name: string) =>
  requests.filter((request) => request.path.endsWith(`/${name}`));

export const bodyOf = (request: TransportRequest | undefined) =>
  request?.body as
    { params?: unknown; page?: unknown; payload?: unknown; expected?: unknown } | undefined;
