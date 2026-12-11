import {
  KernelError,
  KernelInvariantError,
  StageRejection,
  fieldError,
  validationFailed,
} from '@procedureos/kernel';
import { Err } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { FitVerificationError } from '../fit/types.js';
import { BodyRejection } from './body-guard.js';
import { errorResponse, mapError } from './error-mapper.js';

const CID = 'cor_01JF0000000000000000000000';

describe('mapError (S02 design §4.5)', () => {
  it('maps body rejections to VALIDATION_FAILED with the field code and path', () => {
    const { response, unexpected } = mapError(
      new BodyRejection('PROTOTYPE_POLLUTION', ['payload', 'x', 0, '__proto__']),
      CID,
    );
    expect(unexpected).toBe(false);
    expect(response.status).toBe(400);
    expect(response.body.error.fieldErrors).toEqual([
      expect.objectContaining({ path: 'payload.x[0].__proto__', code: 'PROTOTYPE_POLLUTION' }),
    ]);
  });

  it('maps stage rejections with their field errors and remediation', () => {
    const invalid = mapError(
      validationFailed('S4', [fieldError(['payload', 'name'], 'REQUIRED')]),
      CID,
    );
    expect(invalid.unexpected).toBe(false);
    expect(invalid.response.status).toBe(400);
    expect(invalid.response.body.error.fieldErrors).toEqual([
      { path: 'payload.name', code: 'REQUIRED', message: 'This field is required.' },
    ]);

    const remediation = {
      kind: 'CONTACT_ROLE',
      messageKey: 'pos.remediation.contactRole',
      roleKey: 'tenant.admin',
    } as const;
    const gated = mapError(new StageRejection('S6', 'PRECONDITION_FAILED', { remediation }), CID);
    expect(gated.response.status).toBe(412);
    expect(gated.response.body.error.remediation).toEqual(remediation);
    expect(gated.response.body.error).not.toHaveProperty('fieldErrors');

    const forbidden = mapError(new StageRejection('S5', 'FORBIDDEN', { reason: 'X' }), CID);
    expect(forbidden.response.status).toBe(403);
    expect(JSON.stringify(forbidden.response.body)).not.toContain('S5');
  });

  it('maps an S9 authorization outage to 503 with Retry-After', () => {
    const outage = mapError(
      new StageRejection('S9', 'DEPENDENCY_UNAVAILABLE', { reason: 'AUTHZ_TIMEOUT' }),
      CID,
    );
    expect(outage.unexpected).toBe(true);
    expect(outage.response.status).toBe(503);
    expect(outage.response.headers).toEqual({ 'retry-after': '5' });
    expect(outage.response.body.error).toMatchObject({ retryAfterSeconds: 5, retryable: true });
    expect(JSON.stringify(outage.response.body)).not.toContain('AUTHZ_TIMEOUT');
  });

  it('logs a handler defect and contention, but not a refusal, as unexpected', () => {
    const defect = mapError(new StageRejection('S12', 'INTERNAL_ERROR', { reason: 'X' }), CID);
    expect(defect.unexpected).toBe(true);
    expect(defect.response.status).toBe(500);
    const contention = mapError(
      new StageRejection('S14', 'DEPENDENCY_UNAVAILABLE', {
        messageKey: 'pos.error.contention',
        reason: 'CONTENTION',
      }),
      CID,
    );
    expect(contention.unexpected).toBe(true);
    expect(contention.response.headers).toEqual({ 'retry-after': '5' });
    expect(mapError(new StageRejection('S12', 'PRECONDITION_FAILED'), CID).unexpected).toBe(false);
  });

  it('answers a concealed S9 denial exactly like a missing resource at S8 (S02-AC-010)', () => {
    const missing = mapError(
      new StageRejection('S8', 'NOT_FOUND', { reason: 'RESOURCE_NOT_FOUND' }),
      CID,
    );
    const concealed = mapError(
      new StageRejection('S9', 'NOT_FOUND', {
        reason: 'CONCEALED',
        authz: {
          policyVersionId: 'apv_1',
          evaluatedPrincipal: 'user:acc-1',
          reasons: ['NO_GRANT'],
        },
      }),
      CID,
    );
    expect(JSON.stringify(concealed.response)).toBe(JSON.stringify(missing.response));
  });

  it('produces bodies that satisfy the contracts Err schema', () => {
    const errors: unknown[] = [
      new BodyRejection('PAYLOAD_TOO_LARGE', []),
      { code: 'FST_ERR_CTP_INVALID_JSON_BODY' },
      validationFailed('S4', [fieldError(['payload', 'name'], 'REQUIRED')]),
      new StageRejection('S6', 'PRECONDITION_FAILED', { messageKey: 'pos.error.featureDisabled' }),
      new KernelError('DEPENDENCY_UNAVAILABLE', 'pool timeout'),
      new Error('boom'),
    ];
    for (const error of errors) {
      expect(Err.safeParse(mapError(error, CID).response.body).success).toBe(true);
    }
  });

  it('maps FIT failures to 401, and outages to 503 with Retry-After', () => {
    expect(mapError(new FitVerificationError('FIT_EXPIRED'), CID).response.status).toBe(401);
    const outage = mapError(new FitVerificationError('FIT_RESOLVER_UNAVAILABLE'), CID).response;
    expect(outage.status).toBe(503);
    expect(outage.headers).toEqual({ 'retry-after': '5' });
    expect(outage.body.error).toMatchObject({
      code: 'DEPENDENCY_UNAVAILABLE',
      retryAfterSeconds: 5,
    });
  });

  it('maps kernel errors with their retry hint and never leaks the internal message', () => {
    const limited = mapError(
      new KernelError('RATE_LIMITED', 'bucket tenant:abc empty', { retryAfterSeconds: 2.2 }),
      CID,
    ).response;
    expect(limited.status).toBe(429);
    expect(limited.headers).toEqual({ 'retry-after': '3' });
    expect(JSON.stringify(limited.body)).not.toContain('bucket');
    const stale = mapError(new KernelError('CONFLICT_STALE_REVISION', 'rev 3 != 4'), CID);
    expect(stale.unexpected).toBe(false);
    expect(stale.response.status).toBe(409);
  });

  it('treats defects and unknown errors as INTERNAL_ERROR without details', () => {
    const defect = mapError(new KernelInvariantError('x.y', 'SELECT * FROM secret'), CID);
    expect(defect.unexpected).toBe(true);
    expect(defect.response.status).toBe(500);
    expect(JSON.stringify(defect.response.body)).not.toContain('SELECT');
    expect(mapError('boom', CID).response.body.error.code).toBe('INTERNAL_ERROR');
  });

  it('maps Fastify body errors to field errors', () => {
    expect(
      mapError({ code: 'FST_ERR_CTP_BODY_TOO_LARGE' }, CID).response.body.error.fieldErrors?.[0]
        ?.code,
    ).toBe('PAYLOAD_TOO_LARGE');
    expect(
      mapError({ code: 'FST_ERR_CTP_INVALID_MEDIA_TYPE' }, CID).response.body.error.fieldErrors?.[0]
        ?.code,
    ).toBe('INVALID_FORMAT');
  });

  it('falls back to the catalog message for unknown message keys', () => {
    const res = errorResponse('NOT_FOUND', CID, { messageKey: 'pos.no.such.key' });
    expect(res.body.error.messageKey).toBe('pos.error.notFound');
  });
});
