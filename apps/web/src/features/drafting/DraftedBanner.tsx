import { buildDeepLink } from '@procedureos/contracts';
import type { PrefixedId } from '@procedureos/contracts';
import { Msg } from '../../app/i18n/Msg.js';
import { SEP } from '../../app/ui/Sep.js';
import { Link } from '../../app/routing/Router.js';
import { useDraftedRun } from './useDraftedRun.js';
import './drafting.css';

/**
 * A calm note on a procedure version whose draft came from a drafting run: how it was drafted,
 * from which source, and how many suggestions still need a person. The element-level markers
 * (`x-pos-extraction`) are not served to the UI yet, so there is no per-element tag here.
 */
export function DraftedBanner({
  draftId,
}: {
  draftId: PrefixedId<'drf'> | undefined;
}): React.JSX.Element | null {
  const drafted = useDraftedRun(draftId);
  if (drafted === undefined) return null;
  const { run, source } = drafted;
  const name = source.title ?? source.externalId;
  return (
    <p className="pos-drafted" data-testid="drafted-banner">
      <span>
        <Msg
          id={run.mode === 'AI' ? 'pos.drafting.banner.ai' : 'pos.drafting.banner.skeleton'}
          values={{ source: name }}
        />
      </span>
      <span aria-hidden="true">{SEP}</span>
      <Msg id="pos.drafting.banner.review" values={{ count: run.reviewItemCount }} />
      <Link to={buildDeepLink('source', { sourceId: source.sourceId })}>
        <Msg id="pos.drafting.banner.link" />
      </Link>
    </p>
  );
}
