import { openHandlerContext } from '../handler-context.js';
import type { HandlerContextInput, HandlerEffects, HandlerResult } from '../handler-context.js';
import type { AnyCommandDefinition } from '../registry.js';

export type HandlerOutcome = {
  readonly output: HandlerResult<unknown>;
  readonly effects: HandlerEffects;
};

/**
 * S12 (S02-DR-021/022): runs the handler in its constrained context. The context closes when the
 * handler settles, so an effect recorded afterwards (an unawaited promise) fails loudly instead of
 * being lost. Errors propagate: the command bus rolls back and classifies them.
 */
export async function runHandler(
  definition: Pick<AnyCommandDefinition, 'handler'>,
  payload: Record<string, unknown>,
  input: HandlerContextInput,
): Promise<HandlerOutcome> {
  const scope = openHandlerContext(input);
  try {
    const output = await definition.handler(scope.context, payload);
    return { output, effects: scope.effects };
  } finally {
    scope.close();
  }
}
