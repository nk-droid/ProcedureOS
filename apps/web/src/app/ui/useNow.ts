import { useEffect, useState } from 'react';

/** The current time, refreshed every `tickMs` so relative labels stay current. */
export function useNow(tickMs: number): number {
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
