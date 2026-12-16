import { z } from 'zod';
import { zInstant, zJsonValue } from '../validation/index.js';
import { GateStatus, PublicationGateCode, TestFixtureClass } from './enums.js';

const zFraction = z.number().min(0).max(1);

/**
 * Publication gate policy (S09-DR-031). R1 evaluates diagnostics and IR presence only (PRG-DEC-02);
 * the test clauses are kept so a stricter policy can be stored and tightened but not weakened.
 */
export const PublicationGateTestsPolicy = z.strictObject({
  requireAllPass: z.boolean(),
  minimumTests: z.number().int().min(0).max(10_000),
  requiredFixtureClasses: z.array(TestFixtureClass).max(10),
  minNodeCoverage: zFraction.optional(),
  minBranchCoverage: zFraction.optional(),
});
export type PublicationGateTestsPolicy = z.output<typeof PublicationGateTestsPolicy>;

export const PublicationGatePolicy = z.strictObject({
  tests: PublicationGateTestsPolicy,
  sourceDrift: z.enum(['OFF', 'WARN', 'BLOCK']).optional(),
});
export type PublicationGatePolicy = z.output<typeof PublicationGatePolicy>;

export const DEFAULT_GATE_POLICY: PublicationGatePolicy = {
  tests: { requireAllPass: false, minimumTests: 0, requiredFixtureClasses: [] },
};

export const GateResult = z.strictObject({
  gate: PublicationGateCode,
  status: GateStatus,
  details: z.record(z.string().max(64), zJsonValue({ maxBytes: 8_192 })),
  evaluatedAt: zInstant,
});
export type GateResult = z.output<typeof GateResult>;
