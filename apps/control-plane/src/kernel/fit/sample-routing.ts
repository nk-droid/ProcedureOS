import type { FieldError, Principal, TenantId, TrustedContext } from '@procedureos/contracts';
import { fieldError } from '@procedureos/kernel';
import type { ErrorResponse } from '../http/error-mapper.js';
import { errorResponse } from '../http/error-mapper.js';

/**
 * Sample-workspace routing (judge path A2, plans/specs/00-program/judge-path-and-ai-drafter.md
 * §3). The Custom UI names the workspace and the acting persona in two headers; the server alone
 * decides what they mean. A request is LIVE unless it says `sample`; only then is it moved to the
 * live tenant's current sample tenant and acted as the persona, with the real account kept as the
 * operator. A persona can therefore never act in a live tenant: LIVE contexts are built from the
 * verified token only.
 */
export const WORKSPACE_HEADER = 'x-pos-workspace';
export const PERSONA_HEADER = 'x-pos-persona';

/**
 * The persona an agent reads the sample workspace as: the requester who started every sample run.
 * The server fixes it, so a call can ask for the sample workspace but never choose who it acts as.
 */
export const AGENT_SAMPLE_PERSONA = 'requester-author';

/** Persona keys: lowercase words joined by hyphens. */
const PERSONA_KEY = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/** Raw header values as Node gives them. */
export type WorkspaceHeaders = {
  readonly workspace?: string | readonly string[] | undefined;
  readonly persona?: string | readonly string[] | undefined;
};

/** What the headers asked for, once their shape is valid. */
export type WorkspaceRequest =
  { readonly workspace: 'LIVE' } | { readonly workspace: 'SAMPLE'; readonly persona: string };

/** The sample module's side of routing, injected at composition. */
export type SampleWorkspaceRouting = {
  /** The live tenant's current, ready sample tenant, or `null` when it has none. */
  readonly currentSampleTenant: (live: TrustedContext) => Promise<TenantId | null>;
  /** The synthetic principal of a persona key, or `undefined` for an unknown key. */
  readonly persona: (key: string) => Principal | undefined;
};

export const SAMPLE_ROUTING_REASONS = [
  'SAMPLE_WORKSPACE_INVALID',
  'SAMPLE_WORKSPACE_REQUIRED',
  'SAMPLE_PERSONA_REQUIRED',
  'SAMPLE_PERSONA_UNKNOWN',
  'SAMPLE_WORKSPACE_NOT_ALLOWED',
  'SAMPLE_WORKSPACE_NOT_FOUND',
] as const;
export type SampleRoutingReason = (typeof SAMPLE_ROUTING_REASONS)[number];

/** A refused workspace or persona header; mapped to a typed error envelope by the HTTP layer. */
export class SampleRoutingError extends Error {
  constructor(readonly reason: SampleRoutingReason) {
    super(reason);
    this.name = 'SampleRoutingError';
  }
}

function single(value: string | readonly string[] | undefined): string | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value === 'string') return value.trim() === '' ? undefined : value.trim();
  // A repeated header is ambiguous.
  return null;
}

/** Validates the headers' shape; tenant facts are checked by the context builder. */
export function parseWorkspaceHeaders(headers: WorkspaceHeaders): WorkspaceRequest {
  const workspace = single(headers.workspace);
  const persona = single(headers.persona);
  if (workspace === null) throw new SampleRoutingError('SAMPLE_WORKSPACE_INVALID');
  if (persona === null) throw new SampleRoutingError('SAMPLE_PERSONA_UNKNOWN');
  const kind = workspace?.toLowerCase();
  if (kind !== undefined && kind !== 'live' && kind !== 'sample') {
    throw new SampleRoutingError('SAMPLE_WORKSPACE_INVALID');
  }
  if (kind !== 'sample') {
    if (persona !== undefined) throw new SampleRoutingError('SAMPLE_WORKSPACE_REQUIRED');
    return { workspace: 'LIVE' };
  }
  if (persona === undefined) throw new SampleRoutingError('SAMPLE_PERSONA_REQUIRED');
  if (persona.length > 64 || !PERSONA_KEY.test(persona)) {
    throw new SampleRoutingError('SAMPLE_PERSONA_UNKNOWN');
  }
  return { workspace: 'SAMPLE', persona };
}

const HEADER_OF: Readonly<Record<SampleRoutingReason, string>> = {
  SAMPLE_WORKSPACE_INVALID: WORKSPACE_HEADER,
  SAMPLE_WORKSPACE_REQUIRED: PERSONA_HEADER,
  SAMPLE_PERSONA_REQUIRED: PERSONA_HEADER,
  SAMPLE_PERSONA_UNKNOWN: PERSONA_HEADER,
  SAMPLE_WORKSPACE_NOT_ALLOWED: WORKSPACE_HEADER,
  SAMPLE_WORKSPACE_NOT_FOUND: WORKSPACE_HEADER,
};

/**
 * The envelope of a refusal: header problems are `VALIDATION_FAILED`, a surface or route that
 * cannot act in a sample workspace is `FORBIDDEN`, a tenant without one is `PRECONDITION_FAILED`.
 * The field error names the header and the reason as `CUSTOM:<reason>`.
 */
export function sampleRoutingResponse(
  error: SampleRoutingError,
  correlationId: string,
): ErrorResponse {
  const errors: FieldError[] = [
    fieldError(['headers', HEADER_OF[error.reason]], `CUSTOM:${error.reason}`),
  ];
  const code =
    error.reason === 'SAMPLE_WORKSPACE_NOT_ALLOWED'
      ? 'FORBIDDEN'
      : error.reason === 'SAMPLE_WORKSPACE_NOT_FOUND'
        ? 'PRECONDITION_FAILED'
        : 'VALIDATION_FAILED';
  return errorResponse(code, correlationId, { fieldErrors: errors });
}
