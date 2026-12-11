import { Msg } from '../../app/i18n/Msg.js';
import { PageHeader } from '../../app/routing/screens.js';
import type { ScreenProps } from '../../app/routing/screens.js';
import { ClaimAdministrationCard } from '../onboarding/ClaimAdministrationCard.js';
import { SystemStatusCard } from '../system/SystemStatusCard.js';

/**
 * Landing page (`/overview`). The metric tiles come with the experience aggregator
 * (`getOverviewDashboard`, T17-0xx WP-H); until then it shows the control-plane status. While the
 * tenant has no administrator it also offers the claim (interim slice of T17-033).
 */
export function OverviewScreen({ title }: ScreenProps): React.JSX.Element {
  return (
    <>
      <PageHeader title={title} />
      <p className="pos-page-intro">
        <Msg id="pos.overview.intro" />
      </p>
      <ClaimAdministrationCard />
      <SystemStatusCard />
    </>
  );
}
