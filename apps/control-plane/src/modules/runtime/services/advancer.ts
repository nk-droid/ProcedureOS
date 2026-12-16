import type { RuntimeAdvancer } from '../jobs/advance.job.js';
import type { RuntimeEngine } from './engine.js';
import type { RuntimeIrCache } from './ir-cache.js';

/**
 * The core loop behind `runtime.advance` (S10-DR-082, T10-017): the locked run's pinned IR, then
 * one `ADVANCE` reduction to quiescence, persisted with its events and effects. A budget overflow
 * flags the run again and asks for another advance.
 */
export function engineAdvancer(irs: RuntimeIrCache, engine: RuntimeEngine): RuntimeAdvancer {
  return {
    async advance(tx, loaded, at) {
      const { run } = loaded.state;
      const pinned = await irs.load(tx, run.procedureVersionId, run.artifactHash);
      await engine.apply(tx, loaded, pinned, { kind: 'ADVANCE' }, at);
    },
  };
}
