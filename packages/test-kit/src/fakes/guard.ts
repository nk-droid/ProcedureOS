import type { Environment } from '@procedureos/contracts';

/*
 * Fakes never reach a staging or production process. Every fake registers itself when built;
 * the composition root calls {@link assertNoFakesInProduction} at boot with its bound environment,
 * and a fake method called under such a context fails too (S09 T09-005 edge case).
 */
const loaded = new Set<string>();

export class FakeInProductionError extends Error {
  readonly fakes: readonly string[];

  constructor(fakes: readonly string[], environment: string) {
    super(`test-kit fakes are loaded in the ${environment} environment: ${fakes.join(', ')}`);
    this.name = 'FakeInProductionError';
    this.fakes = fakes;
  }
}

/** Called by every fake's constructor. */
export function trackFake(name: string): void {
  loaded.add(name);
}

/** Boot check: throws when any fake is loaded and the environment is not `development`. */
export function assertNoFakesInProduction(environment: Environment): void {
  if (environment !== 'development' && loaded.size > 0) {
    throw new FakeInProductionError([...loaded].sort(), environment);
  }
}

/** Per-call check against the context the fake is invoked with. */
export function refuseOutsideDevelopment(name: string, environment: Environment): void {
  if (environment !== 'development') throw new FakeInProductionError([name], environment);
}

/** For tests of the guard itself. */
export function resetLoadedFakes(): void {
  loaded.clear();
}
