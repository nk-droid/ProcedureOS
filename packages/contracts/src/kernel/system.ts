import { z } from 'zod';
import type { Instant } from '../time.js';

/**
 * `getSystemStatus` kernel query (IF-02 round trip; S02 PA list, S01 design §4.2).
 * Tenant-data-free: proves the Forge → control plane invocation was verified.
 * Initial version created by S01 on 10 Dec; owned by S02 from 11 Dec (IF-03).
 */
export const SURFACES = [
  'UI_GLOBAL_PAGE',
  'UI_PROJECT_PAGE',
  'UI_ISSUE_PANEL',
  'UI_MACRO',
  'UI_ADMIN',
  'ROVO_ACTION',
  'MCP_TOOL',
  'PRODUCT_TRIGGER',
  'LIFECYCLE',
  'SCHEDULED',
  'WORKER',
] as const;
export type Surface = (typeof SURFACES)[number];

export const ENVIRONMENTS = ['development', 'staging', 'production'] as const;
export type Environment = (typeof ENVIRONMENTS)[number];

export type PrincipalType = 'USER' | 'AGENT_ON_BEHALF_OF_USER' | 'APP' | 'SYSTEM_JOB';

export const GetSystemStatusRequest = z
  .object({
    query: z.literal('getSystemStatus'),
    schemaVersion: z.literal('1'),
    params: z.object({}).strict(),
  })
  .strict();
export type GetSystemStatusRequest = z.infer<typeof GetSystemStatusRequest>;

export type SystemStatus = {
  service: 'procedureos-control-plane';
  /** CalVer or `0.0.0-dev`. */
  version: string;
  /** 40-hex git SHA (or 40 zeros for local builds). */
  buildSha: string;
  environment: Environment;
  invocation: {
    verified: true;
    /** `UNKNOWN` when the FIT module type is not yet mapped [VERIFY: SPK-01 Q01]. */
    surface: Surface | 'UNKNOWN';
    principalType: PrincipalType;
    installationBound: boolean;
  };
  serverTime: Instant;
};

/** Unauthenticated liveness payload for `GET /v1/health`. */
export type HealthStatus = {
  status: 'ok';
  service: 'procedureos-control-plane';
  version: string;
  buildSha: string;
};
