import { describe, expect, it } from 'vitest';
import { PosError } from '../../bridge/errors.js';
import type { PosErrorCode } from '../../bridge/errors.js';
import { refusalCopy, refusalReasons } from '../refusalCopy.js';

const refused = (code: PosErrorCode, ...reasons: readonly string[]) =>
  new PosError({
    code,
    message: 'Server text',
    retryable: false,
    fieldErrors: reasons.map((reason, i) => ({
      path: `reasons.${String(i)}`,
      code: `CUSTOM:${reason}`,
      message: 'x',
    })),
  });

describe('refusalCopy', () => {
  it('names the separate publishing duty for a refused publish, whatever the check', () => {
    expect(refusalCopy('publishProcedureVersion', refused('FORBIDDEN'))).toEqual({
      titleId: 'pos.refusal.publish.title',
      messageId: 'pos.refusal.publish.forbidden',
    });
    expect(refusalCopy('publishProcedureVersion', refused('SOD_VIOLATION'))).toEqual({
      titleId: 'pos.refusal.publish.title',
      messageId: 'pos.refusal.publish.sod',
    });
    // The local policy's contributor gate is the same rule.
    expect(
      refusalCopy(
        'publishProcedureVersion',
        refused('PUBLICATION_BLOCKED', 'GATE_SOD_PUBLISHER_CONTRIBUTOR'),
      )?.messageId,
    ).toBe('pos.refusal.publish.sod');
    // Other failed gates are not a separation-of-duties refusal.
    expect(
      refusalCopy(
        'publishProcedureVersion',
        refused('PUBLICATION_BLOCKED', 'GATE_SOD_PUBLISHER_CONTRIBUTOR', 'GATE_DIAGNOSTICS_ERRORS'),
      ),
    ).toBeUndefined();
  });

  it('names who must decide, review or act for the other separation-of-duties refusals', () => {
    expect(refusalCopy('recordQualificationDecision', refused('SOD_VIOLATION'))?.titleId).toBe(
      'pos.refusal.decide.title',
    );
    expect(refusalCopy('decideApproval', refused('SOD_VIOLATION'))).toEqual({
      titleId: 'pos.refusal.decide.title',
    });
    expect(refusalCopy('recordEvidenceAssessment', refused('SOD_VIOLATION'))).toEqual({
      titleId: 'pos.refusal.assess.title',
      messageId: 'pos.refusal.assess.sod',
    });
    expect(refusalCopy('startExecution', refused('SOD_VIOLATION'))).toEqual({
      titleId: 'pos.refusal.sod.title',
    });
  });

  it('calls a refused action a refused action, and leaves other codes to the state copy', () => {
    expect(refusalCopy('startExecution', refused('FORBIDDEN'))).toEqual({
      titleId: 'pos.refusal.forbidden.title',
    });
    expect(refusalCopy('startExecution', refused('PRECONDITION_FAILED'))).toBeUndefined();
  });
});

describe('refusalReasons', () => {
  it('lists the owner reasons once, without the CUSTOM prefix, and ignores field codes', () => {
    const error = new PosError({
      code: 'SOD_VIOLATION',
      message: 'x',
      retryable: false,
      fieldErrors: [
        { path: 'reasons.0', code: 'CUSTOM:DECIDER_NOT_INDEPENDENT', message: 'x' },
        { path: 'reasons.1', code: 'CUSTOM:DECIDER_NOT_INDEPENDENT', message: 'x' },
        { path: 'payload.rationale', code: 'TOO_SMALL', message: 'x' },
      ],
    });
    expect(refusalReasons(error)).toEqual(['DECIDER_NOT_INDEPENDENT']);
  });
});
