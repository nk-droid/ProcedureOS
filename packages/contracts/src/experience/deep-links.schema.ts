import { z } from 'zod';
import { DEEP_LINK_MAX_LENGTH, parseDeepLink } from './deep-links.js';

/**
 * A deep link string inside the S17 route grammar (S17-DR-014), for producers such as error
 * remediation, S16 agent responses and S15 notifications. Kept apart from `deep-links.ts` so the
 * browser bundle that only parses links does not carry Zod.
 */
export const DeepLinkPath = z
  .string()
  .max(DEEP_LINK_MAX_LENGTH)
  .refine((value) => parseDeepLink(value) !== null, {
    error: 'Not a ProcedureOS deep link (S17 design §5.2)',
  });
export type DeepLinkPath = z.infer<typeof DeepLinkPath>;
