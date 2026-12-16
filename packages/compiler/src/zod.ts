/**
 * Zod for `@procedureos/compiler`, configured jitless (S06-DR-034); see
 * `packages/pdl/src/common/zod.ts`. Zod reads the flag when a schema is constructed, so modules
 * that build schemas import `z` from here and the package entry imports this module first.
 */
import { z } from 'zod';

z.config({ jitless: true });

export { z };
