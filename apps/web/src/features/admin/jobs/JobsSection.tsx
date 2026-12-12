import { Msg } from '../../../app/i18n/Msg.js';
import { JobHealthPanel } from './JobHealthPanel.js';

/*
 * Background jobs (T17-032, design §5.5; S02 design §4.4, ADM-007): the health of the tenant's
 * background work. It is S02's and needs `tenant.admin` (the navigation rule says the same); a
 * caller without it gets `FORBIDDEN`, shown as the denied state. Integration-specific jobs (S15
 * `listIntegrationJobs`) are not served yet and are not shown here.
 */

export function JobsSection(): React.JSX.Element {
  return (
    <>
      <p className="pos-page-intro">
        <Msg id="pos.admin.jobs.intro" />
      </p>
      <JobHealthPanel />
    </>
  );
}
