import type { CommandEnvelope, Sha256, TrustedContext } from '@procedureos/contracts';
import type { FlagReader, FlagSnapshot } from '../flags/snapshot.js';
import { StageRejection } from './rejection.js';
import type { PipelineStage } from './rejection.js';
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
  /** Paths of client identity fields S3 discarded, for the security signal (S02-DR-008). */
  readonly onIdentityFieldsStripped?: (paths: readonly string[]) => void;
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
 * `progress.stage` names the stage running, for failures that are not rejections.
 */
export async function runPreflight(
  input: PreflightInput,
  progress: { stage: PipelineStage } = { stage: 'S3' },
): Promise<Preflight> {
  progress.stage = 'S3';
  const definition = resolveCommand(input.registry, input.routeName);
  const parsed = parseEnvelope(definition, input.body);
  if (parsed.stripped.length > 0) input.onIdentityFieldsStripped?.(parsed.stripped);
  try {
    progress.stage = 'S4';
    const payload = validatePayload(definition, parsed.envelope);
    progress.stage = 'S5';
    checkPrincipalPolicy(definition, input.ctx);
    progress.stage = 'S6';
    const flags = await gateFlag(definition, input.ctx, input.flags);
    return { definition, ...parsed, payload, flags };
  } catch (error) {
    if (!(error instanceof StageRejection)) throw error;
    throw error.withRequest({
      command: parsed.envelope.command,
      commandId: parsed.envelope.commandId,
      requestHash: parsed.requestHash,
      expected: parsed.envelope.expected ?? [],
    });
  }
}
