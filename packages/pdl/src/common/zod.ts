/**
 * Zod for `@procedureos/pdl`, configured jitless (S06-DR-034). Schemas are interpreted and never
 * compiled into functions at runtime, so validation runs under a Custom UI CSP without
 * `unsafe-eval`.
 *
 * Zod reads the flag when a schema is constructed, not when it parses. Every module that builds
 * schemas therefore imports `z` from here (ESLint bans importing `zod` values elsewhere), and the
 * package entry imports this module first.
 */
import { z } from 'zod';

z.config({ jitless: true });

export { z };
