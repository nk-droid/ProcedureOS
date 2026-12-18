/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from 'vitest';
import { waitFor } from '../../test/render.js';
import { errResponse, okResponse } from '../../test/transport.js';
import {
  NOW,
  baseRoutes,
  main,
  mountShell,
  page,
  uid,
  unmountShell,
} from '../__tests__/harness.js';
import { PROCEDURE } from '../__tests__/procedureData.js';
import { SOURCE_SUMMARY } from '../sources/__tests__/data.js';

afterEach(unmountShell);

const STATUS = {
  service: 'procedureos-control-plane',
  version: '1.2.3',
  buildSha: 'abcdef1234567890abcdef1234567890abcdef12',
  environment: 'development',
  invocation: {
    verified: true,
    surface: 'UI_GLOBAL_PAGE',
    principalType: 'USER',
    installationBound: true,
  },
  serverTime: NOW,
};

const run = (seed: string, state: string, key = 'manufacturing.supplier-qualification') => ({
  runId: uid('run', seed),
  procedure: {
    id: PROCEDURE.id,
    key,
    versionId: uid('pv', '01JPV1'),
    versionLabel: '1.0.0',
  },
  state,
  blockReasonCodes: [],
  dataOrigin: 'LIVE',
  route: 'enhancedDueDiligence',
  updatedAt: NOW,
});

const routes = (extra = {}) =>
  baseRoutes({
    getSystemStatus: okResponse(STATUS),
    getClaimStatus: okResponse({ claimable: false }),
    listProcedures: page([{ ...PROCEDURE, latestPublishedSemver: '1.0.0' }, PROCEDURE]),
    listExecutions: page([run('01JRN1', 'RUNNING'), run('01JRN2', 'COMPLETED')]),
    listSources: page([SOURCE_SUMMARY]),
    ...extra,
  });

describe('Overview home page', () => {
  it('shows linked counts and the recent runs', async () => {
    const { container } = await mountShell('/overview', routes());
    await waitFor(() => {
      expect(main(container).textContent).toContain('Recent runs');
      expect(main(container).querySelectorAll('.pos-home__run')).toHaveLength(2);
    });
    const stats = [...main(container).querySelectorAll('a.pos-home__stat')];
    expect(stats.map((a) => a.getAttribute('href'))).toEqual([
      '/procedures',
      '/executions',
      '/sources',
    ]);
    expect(stats.map((a) => a.querySelector('.pos-home__stat-value')?.textContent)).toEqual([
      '1',
      '1',
      '1',
    ]);
    expect(stats[0]?.textContent).toContain('2 procedures in the library');
    expect(stats[1]?.textContent).toContain('1 completed');
    const first = main(container).querySelector('.pos-home__run a');
    expect(first?.textContent).toBe('Supplier qualification');
    expect(first?.getAttribute('href')).toBe(`/executions/${uid('run', '01JRN1')}`);
    expect(main(container).textContent).not.toContain('Get started');
  });

  it('offers the first steps when nothing exists yet', async () => {
    const { container } = await mountShell(
      '/overview',
      routes({ listProcedures: page([]), listExecutions: page([]), listSources: page([]) }),
    );
    await waitFor(() => {
      expect(main(container).textContent).toContain('Get started');
    });
    const links = [...main(container).querySelectorAll('.pos-home__step a')];
    expect(links.map((a) => a.getAttribute('href'))).toEqual([
      '/sources',
      '/procedures',
      '/executions',
    ]);
    expect(main(container).textContent).not.toContain('Recent runs');
  });

  it('keeps the other cards when one query fails', async () => {
    const { container } = await mountShell(
      '/overview',
      routes({ listSources: errResponse('DEPENDENCY_UNAVAILABLE', { retryable: true }) }),
    );
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="pos-error-state"]')).not.toBeNull();
    });
    expect(main(container).querySelectorAll('a.pos-home__stat')).toHaveLength(2);
    expect(main(container).querySelectorAll('.pos-home__run')).toHaveLength(2);
  });

  it('folds the control plane into Technical details behind one Connected line', async () => {
    const { container } = await mountShell('/overview', routes());
    await waitFor(() => {
      expect(main(container).querySelector('.pos-home__status-line')?.textContent).toBe(
        'Connected',
      );
    });
    const details = main(container).querySelector('details[data-testid="system-details"]');
    expect(details?.hasAttribute('open')).toBe(false);
    expect(details?.textContent).toContain('1.2.3');
    expect(main(container).textContent).not.toContain('will appear here');
  });
});
