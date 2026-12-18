import { createPosClient } from './posClient.js';
import type { PosClient, PosClientOptions } from './posClient.js';
import { forgeRemoteTransport } from './transport.js';
import type { Transport } from './transport.js';

/**
 * The client an entry uses: Forge Remote in a Forge iframe; the fixture transport in the local
 * harness; result-schema validation in development builds only (design §4.2). The development
 * branches are dropped from production bundles.
 */
export function createAppPosClient(options: {
  readonly harness: boolean;
  readonly onError?: PosClientOptions['onError'];
  readonly onCommandSuccess?: PosClientOptions['onCommandSuccess'];
  readonly requestHeaders?: PosClientOptions['requestHeaders'];
}): PosClient {
  let transport: Transport = forgeRemoteTransport;
  let validateResult: PosClientOptions['validateResult'];
  if (import.meta.env.DEV) {
    if (options.harness) {
      transport = async (request) => {
        const { harnessTransport } = await import('../harness/transport.js');
        return harnessTransport(request);
      };
    }
    validateResult = async (name, result) => {
      const { validateKnownResult } = await import('./devValidation.js');
      validateKnownResult(name, result);
    };
  }
  return createPosClient({
    transport,
    guardMode: import.meta.env.PROD ? 'strip' : 'throw',
    ...(validateResult === undefined ? {} : { validateResult }),
    ...(options.onError === undefined ? {} : { onError: options.onError }),
    ...(options.onCommandSuccess === undefined
      ? {}
      : { onCommandSuccess: options.onCommandSuccess }),
    ...(options.requestHeaders === undefined ? {} : { requestHeaders: options.requestHeaders }),
  });
}
