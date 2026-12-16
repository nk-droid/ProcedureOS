import { describe, expect, it } from 'vitest';
import { referenceIR } from '../../test/integration/support/qualification-ir.js';
import { qualificationPublicationCheck } from './qualification.js';

/** T13-023 / S13-AC-034: the publication check S06/S09 run on a qualification procedure. */
describe('qualificationPublicationCheck', () => {
  const check = (ir: Record<string, unknown>) =>
    qualificationPublicationCheck(ir, { externalAuthorityEnabled: false }).map((d) => [
      d.code,
      d.severity,
    ]);

  it('blocks a qualification procedure without a decision authority', () => {
    expect(check({ ...referenceIR(), decisionAuthority: null })).toEqual([
      ['QUALIFICATION_AUTHORITY_MISSING', 'ERROR'],
    ]);
  });

  it('lets the internal-record reference procedure publish with a warning', () => {
    expect(check(referenceIR())).toEqual([['QUALIFICATION_CONSUMING_PROCESS_MISSING', 'WARNING']]);
  });
});
