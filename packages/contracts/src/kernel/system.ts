import { z } from 'zod';
import { ENVIRONMENTS, PRINCIPAL_TYPES, SURFACES } from '../context.js';
import { zInstant } from '../validation/index.js';

/**
 * `getSystemStatus` kernel query (IF-02 round trip; S02 PA list, S01 design §4.2).
 * Tenant-data-free: proves the Forge → control plane invocation was verified.
 * Initial version created by S01 on 10 Dec; owned by S02 from 11 Dec (IF-03).
 */
export const GetSystemStatusRequest = z
  .object({
    query: z.literal('getSystemStatus'),
    schemaVersion: z.literal('1'),
    params: z.object({}).strict(),
  })
  .strict();
export type GetSystemStatusRequest = z.infer<typeof GetSystemStatusRequest>;

/** The `getSystemStatus` result; the kernel query validates its output against it. */
export const SystemStatus = z
  .object({
    service: z.literal('procedureos-control-plane'),
    /** CalVer or `0.0.0-dev`. */
    version: z.string().min(1).max(64),
    /** 40-hex git SHA (or 40 zeros for local builds). */
    buildSha: z
      .string()
      .length(40)
      .regex(/^[0-9a-f]{40}$/),
    environment: z.enum(ENVIRONMENTS),
    invocation: z
      .object({
        verified: z.literal(true),
        /** `UNKNOWN` when the FIT module type is not yet mapped [VERIFY: SPK-01 Q01]. */
        surface: z.enum([...SURFACES, 'UNKNOWN'] as const),
        principalType: z.enum(PRINCIPAL_TYPES),
        installationBound: z.boolean(),
      })
      .strict(),
    serverTime: zInstant,
  })
  .strict();
export type SystemStatus = z.infer<typeof SystemStatus>;

/** Unauthenticated liveness payload for `GET /v1/health`. */
export type HealthStatus = {
  status: 'ok';
  service: 'procedureos-control-plane';
  version: string;
  buildSha: string;
};
