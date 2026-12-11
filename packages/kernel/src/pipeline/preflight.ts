import type { CommandEnvelope, Sha256, TrustedContext } from '@procedureos/contracts';
import type { FlagReader, FlagSnapshot } from '../flags/snapshot.js';
import { StageRejection } from './rejection.js';
import type { AnyCommandDefinition, CommandRegistry } from './registry.js';
import { parseEnvelope, resolveCommand } from './stages/s03-envelope.js';
import { validatePayload } from './stages/s04-validate.js';
import { checkPrincipalPolicy } from './stages/s05-principal.js';
import { gateFlag } from './stages/s06-flag.js';

export type PreflightInput = {
  readonly registry: Pick<CommandRegistry, 'get'>;
  /** The command name from the route (`/v1/cmd/:name`). */
  readonly routeName: string;
  /** The parsed JSON body; S0 already enforced size and structure limits. */
  readonly body: unknown;
  readonly ctx: TrustedContext;
  readonly flags: FlagReader;
};

export type Preflight = {
  readonly definition: AnyCommandDefinition;
  readonly envelope: CommandEnvelope;
  readonly payload: Record<string, unknown>;
  readonly stripped: readonly string[];
  readonly requestHash: Sha256;
  readonly flags: FlagSnapshot;
};

/**
 * Stages S3–S6 in their fixed order (S02-DR-012), before any transaction. Throws
 * {@link StageRejection}; rejections after S3 carry the parsed request for the rejection audit.
 */
export async function runPreflight(input: PreflightInput): Promise<Preflight> {
  const definition = resolveCommand(input.registry, input.routeName);
  const parsed = parseEnvelope(definition, input.body);
  try {
    const payload = validatePayload(definition, parsed.envelope);
    checkPrincipalPolicy(definition, input.ctx);
    const flags = await gateFlag(definition, input.ctx, input.flags);
    return { definition, ...parsed, payload, flags };
  } catch (error) {
    if (!(error instanceof StageRejection)) throw error;
    throw error.withRequest({
      command: parsed.envelope.command,
      requestHash: parsed.requestHash,
      expected: parsed.envelope.expected ?? [],
    });
  }
}
