import { z } from 'zod';

/**
 * Forge event ingress, `POST /v1/events/forge/{eventKind}` (S02 design §4.1, §5.11; S02-DR-095).
 * The `Ok` result: 202 for an event recorded for the first time, 200 for a redelivery of one
 * already recorded, which schedules nothing more.
 */
export const ForgeEventAccepted = z.strictObject({
  accepted: z.literal(true),
  duplicate: z.boolean(),
});
export type ForgeEventAccepted = z.output<typeof ForgeEventAccepted>;
