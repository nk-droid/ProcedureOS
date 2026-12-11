import { useEffect, useState } from 'react';
import { useIntl } from 'react-intl';
import { Msg } from '../i18n/Msg.js';
import { relativeTimeParts } from './polling.js';

const TICK_MS = 15_000;

function useNow(tickMs: number): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = setInterval(() => {
      setNow(Date.now());
    }, tickMs);
    return () => {
      clearInterval(id);
    };
  }, [tickMs]);
  return now;
}

/**
 * "Updated ‹relative time›" for polled views (S17-DR-011). The note says plainly that changes made
 * in Jira or Confluence take time to appear, so the view never implies instant propagation.
 */
export function UpdatedLabel({
  updatedAt,
  showPropagationNote = false,
}: {
  updatedAt: number;
  showPropagationNote?: boolean;
}): React.JSX.Element | null {
  const intl = useIntl();
  const now = useNow(TICK_MS);
  if (updatedAt <= 0) return null;
  const { value, unit } = relativeTimeParts(updatedAt, Math.max(now, updatedAt));
  return (
    <p className="pos-updated">
      <time dateTime={new Date(updatedAt).toISOString()}>
        <Msg
          id="pos.query.updated"
          values={{ relative: intl.formatRelativeTime(value, unit, { numeric: 'auto' }) }}
        />
      </time>
      {showPropagationNote ? (
        <span className="pos-updated__note">
          <Msg id="pos.query.propagationNote" />
        </span>
      ) : null}
    </p>
  );
}
