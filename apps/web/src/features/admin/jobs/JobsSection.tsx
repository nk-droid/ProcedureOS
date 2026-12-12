import { Msg } from '../../../app/i18n/Msg.js';
import { DeadLetterPanel } from './DeadLetterPanel.js';
import { JobHealthPanel } from './JobHealthPanel.js';

/*
 * Background jobs (T17-032, design §5.5; S02 design §4.4, ADM-007): the health of the tenant's
 * background work and its dead-letter items, to replay or discard. Both are S02's and need
 * `tenant.admin` (the navigation rule says the same); a caller without it gets `FORBIDDEN`, shown
 * as the denied state in each panel. Integration-specific jobs (S15 `listIntegrationJobs`) are not
 * served yet and are not shown here.
 */

export function JobsSection(): React.JSX.Element {
  return (
    <>
      <p className="pos-page-intro">
        <Msg id="pos.admin.jobs.intro" />
      </p>
      <JobHealthPanel />
      <DeadLetterPanel />
    </>
  );
}
