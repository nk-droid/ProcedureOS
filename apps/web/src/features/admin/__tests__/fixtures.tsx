import { AppDataProvider } from '../../../app/AppDataProvider.js';
import { createMemoryHistory } from '../../../app/routing/history.js';
import { WorkspaceShell } from '../../../app/WorkspaceApp.js';
import { render } from '../../../test/render.js';
import type { Rendered } from '../../../test/render.js';
import { fakeTransport, noRetryQueryClient, testDataLayer } from '../../../test/transport.js';
import type { Answer } from '../../../test/transport.js';

export * from './data.js';

export type Routes = Readonly<Record<string, Answer | ((call: number) => Answer)>>;

let view: Rendered | undefined;

export function unmountShell(): void {
  view?.unmount();
  view = undefined;
}

/** The workspace shell at `route` over a fake transport. */
export async function mountShell(route: string, routes: Routes) {
  const fake = fakeTransport(routes);
  const history = createMemoryHistory(route);
  view = await render(
    <AppDataProvider harness={false} layer={testDataLayer(fake.transport, noRetryQueryClient())}>
      <WorkspaceShell history={history} />
    </AppDataProvider>,
  );
  return { container: view.container, requests: fake.requests, history };
}

/** The routed main region. */
export function main(container: HTMLElement): HTMLElement {
  const region = container.querySelector('main');
  if (region === null) throw new Error('No main region');
  return region;
}
