import { z } from 'zod';
import { PublicationGateTestsPolicy } from './gates.js';
import { ReviewPolicy } from './review.js';

/** Per-procedure overrides; strengthen-only (S09-DR-004), checked by the module. */
export const ProcedurePolicyOverrides = z.strictObject({
  review: ReviewPolicy.partial().optional(),
  gates: z
    .strictObject({
      tests: PublicationGateTestsPolicy.partial().optional(),
      sourceDrift: z.enum(['OFF', 'WARN', 'BLOCK']).optional(),
    })
    .optional(),
});
export type ProcedurePolicyOverrides = z.output<typeof ProcedurePolicyOverrides>;
