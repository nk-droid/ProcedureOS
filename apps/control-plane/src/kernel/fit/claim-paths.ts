import type { JWTPayload } from 'jose';
import { FitVerificationError } from './types.js';

/**
 * The ONLY place that knows FIT claim names (S01 design §5.2). Every path below is
 * [VERIFY: SPK-01 Q04] — confirm against decoded real tokens and update this adapter only.
 *
 * Assumed shape (Forge Remote documentation as understood on 10 Dec 2026):
 *   app.installationId, app.id, app.environment.{type,id}, app.module.{type,key},
 *   context.cloudId, principal (accountId; absent for app-only invocations).
 */
export type FitClaims = {
  installationId: string;
  appId: string;
  cloudId: string;
  environment: { type: 'development' | 'staging' | 'production'; id: string };
  accountId: string | null;
  moduleKey: string | null;
  moduleType: string | null;
  issuedAt: number;
  expiresAt: number;
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

function requireStr(v: unknown): string {
  const s = str(v);
  if (s === null) throw new FitVerificationError('FIT_MISSING_CLAIM');
  return s;
}

function normalizeEnvironmentType(v: unknown): FitClaims['environment']['type'] {
  const s = requireStr(v).toLowerCase();
  if (s === 'development' || s === 'staging' || s === 'production') return s;
  throw new FitVerificationError('FIT_MISSING_CLAIM');
}

export function extractFitClaims(payload: JWTPayload): FitClaims {
  const app = isRecord(payload['app']) ? payload['app'] : {};
  const context = isRecord(payload['context']) ? payload['context'] : {};
  const environment = isRecord(app['environment']) ? app['environment'] : {};
  const module = isRecord(app['module']) ? app['module'] : {};
  if (typeof payload.iat !== 'number' || typeof payload.exp !== 'number') {
    throw new FitVerificationError('FIT_MISSING_CLAIM');
  }
  return {
    installationId: requireStr(app['installationId']),
    appId: requireStr(app['id']),
    cloudId: requireStr(context['cloudId']),
    environment: {
      type: normalizeEnvironmentType(environment['type']),
      id: requireStr(environment['id']),
    },
    accountId: str(payload['principal']),
    moduleKey: str(module['key']) ?? str(context['moduleKey']),
    moduleType: str(module['type']),
    issuedAt: payload.iat,
    expiresAt: payload.exp,
  };
}

/**
 * Headers that carry Atlassian tokens when the remote declares `auth.appSystemToken` /
 * `auth.appUserToken` [VERIFY: SPK-01 Q06: not yet observed; the manifest requests neither].
 */
export const FORGE_TOKEN_HEADERS = {
  app: 'x-forge-oauth-system',
  user: 'x-forge-oauth-user',
} as const;
