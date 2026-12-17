/** @vitest-environment jsdom */
import { IssueSecurityAttestations } from '@procedureos/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { buttonNamed, click } from '../../../test/input.js';
import { waitFor } from '../../../test/render.js';
import { errResponse, okResponse } from '../../../test/transport.js';
import { ORG_ADMIN_CAPS, main, mountShell, unmountShell } from './fixtures.js';
import type { Routes } from './fixtures.js';
import { FORBIDDEN, bodyOf, named } from './mappingHarness.js';

afterEach(unmountShell);

const NOW = '2026-12-18T10:00:00.000Z';
const ADMIN = '557058:admin-0001';

const NOT_VERIFIED = {
  registers: [
    { registerKey: 'correctiveActionRegister', status: 'NOT_VERIFIED' },
    { registerKey: 'qualityFindingRegister', status: 'NOT_VERIFIED' },
  ],
};
const attested = (registerKey: string) => ({
  registerKey,
  status: 'ATTESTED',
  projectIds: ['10234'],
  attestedBy: ADMIN,
  attestedAt: NOW,
  verifiedViaApi: true,
});
const VERIFIED = {
  registers: [attested('correctiveActionRegister'), attested('qualityFindingRegister')],
};

async function openSources(routes: Routes) {
  const mounted = await mountShell('/admin/sources', {
    getMyCapabilities: ORG_ADMIN_CAPS,
    ...routes,
  });
  await waitFor(() => {
    expect(main(mounted.container).querySelector('[data-pos-region="LOADING"]')).toBeNull();
    expect(main(mounted.container).querySelector('#pos-sources-security')).not.toBeNull();
  });
  return mounted;
}

const rows = (container: HTMLElement) =>
  [...main(container).querySelectorAll('tbody tr')].map((row) =>
    [...row.querySelectorAll('th, td')].map((cell) => cell.textContent),
  );

describe('sources section: issue-security attestation (T05-016 thin)', () => {
  it('fixtures match the S05 contract', () => {
    for (const fixture of [NOT_VERIFIED, VERIFIED]) {
      expect(IssueSecurityAttestations.parse(fixture)).toStrictEqual(fixture);
    }
  });

  it('lists unverified registers and verifies them on request', async () => {
    let verified = false;
    const { container, requests } = await openSources({
      listIssueSecurityAttestations: () => okResponse(verified ? VERIFIED : NOT_VERIFIED),
      recordIssueSecurityAttestation: () => {
        verified = true;
        return okResponse(VERIFIED);
      },
    });
    expect(rows(container)).toStrictEqual([
      [
        'Corrective actions',
        'Not verified',
        'Coverage stays unknown until a Jira administrator checks.',
      ],
      [
        'Quality findings',
        'Not verified',
        'Coverage stays unknown until a Jira administrator checks.',
      ],
    ]);

    await click(buttonNamed(main(container), 'Verify issue security'));
    await waitFor(() => {
      expect(main(container).querySelector('[role="status"]')?.textContent).toBe(
        'Verified: no issue-security scheme applies to the register projects.',
      );
      expect(rows(container)[0]?.[1]).toBe('No scheme (verified)');
    });
    const sent = named(requests, 'recordIssueSecurityAttestation');
    expect(sent).toHaveLength(1);
    expect(bodyOf(sent[0])?.payload).toStrictEqual({});
    // Outside Jira the name lookup fails, so the account ID is the fallback once it settles.
    await waitFor(() => {
      expect(rows(container)[0]?.[2]).toBe(ADMIN);
    });
    expect(main(container).querySelector('tbody time')?.getAttribute('dateTime')).toBe(NOW);
    expect(buttonNamed(main(container), 'Check again')).toBeDefined();
  });

  it('says when only a Jira administrator can run the check', async () => {
    const { container } = await openSources({
      listIssueSecurityAttestations: okResponse(NOT_VERIFIED),
      recordIssueSecurityAttestation: errResponse('SOURCE_ACCESS_DENIED', {
        fieldErrors: [{ path: 'payload', code: 'CUSTOM:JIRA_ADMIN_REQUIRED', message: 'x' }],
      }),
    });
    await click(buttonNamed(main(container), 'Verify issue security'));
    await waitFor(() => {
      expect(main(container).querySelector('[role="alert"]')?.textContent).toBe(
        'Only a Jira administrator can read issue-security schemes. Ask one to run this check.',
      );
    });
    expect(rows(container)[0]?.[1]).toBe('Not verified');
  });

  it('says when a scheme applies, so nothing was verified', async () => {
    const { container } = await openSources({
      listIssueSecurityAttestations: okResponse(NOT_VERIFIED),
      recordIssueSecurityAttestation: errResponse('PRECONDITION_FAILED', {
        fieldErrors: [{ path: 'payload', code: 'CUSTOM:ISSUE_SECURITY_PRESENT', message: 'x' }],
      }),
    });
    await click(buttonNamed(main(container), 'Verify issue security'));
    await waitFor(() => {
      expect(main(container).querySelector('[role="alert"]')?.textContent).toContain(
        'An issue-security scheme applies to a register project',
      );
    });
  });

  it('renders the denied state for a caller the server refuses', async () => {
    const { container } = await openSources({ listIssueSecurityAttestations: FORBIDDEN });
    await waitFor(() => {
      expect(container.querySelector('[data-testid="pos-permission-denied"]')).not.toBeNull();
    });
  });
});
