/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from 'vitest';
import { PosIntlProvider } from '../../i18n/IntlProvider.js';
import { render } from '../../../test/render.js';
import type { Rendered } from '../../../test/render.js';
import { PosTime } from '../PosTime.js';
import type { PosTimeProps } from '../PosTime.js';

const INSTANT = '2026-12-16T09:30:00Z';
let rendered: Rendered | undefined;

afterEach(() => {
  rendered?.unmount();
  rendered = undefined;
});

async function show(
  props: PosTimeProps,
  timeZone: string,
  locale = 'en',
): Promise<HTMLTimeElement[]> {
  rendered = await render(
    <PosIntlProvider locale={locale} timeZone={timeZone}>
      <PosTime {...props} />
    </PosIntlProvider>,
    { intl: false },
  );
  return Array.from(rendered.container.querySelectorAll('time'));
}

describe('PosTime (S17-AC-032)', () => {
  it('renders one stored instant in each viewer timezone, keeping UTC in dateTime', async () => {
    const [berlin] = await show({ instant: INSTANT, showZone: true }, 'Europe/Berlin');
    expect(berlin?.textContent).toBe('Dec 16, 2026, 10:30 AM GMT+1');
    expect(berlin?.dateTime).toBe('2026-12-16T09:30:00.000Z');
    rendered?.unmount();

    const [kolkata] = await show({ instant: INSTANT, showZone: true }, 'Asia/Kolkata');
    expect(kolkata?.textContent).toBe('Dec 16, 2026, 03:00 PM GMT+5:30');
    expect(kolkata?.dateTime).toBe('2026-12-16T09:30:00.000Z');
  });

  it('formats with the viewer locale', async () => {
    const [time] = await show({ instant: INSTANT, showZone: true }, 'Europe/Berlin', 'de-DE');
    expect(time?.textContent).toBe('16. Dez. 2026, 10:30 MEZ');
  });

  it('omits the zone unless asked and renders date-only values', async () => {
    const [time] = await show({ instant: INSTANT }, 'Europe/Berlin');
    expect(time?.textContent).toBe('Dec 16, 2026, 10:30 AM');
    rendered?.unmount();
    const [date] = await show(
      { instant: '2026-12-16T23:30:00Z', variant: 'date' },
      'Europe/Berlin',
    );
    expect(date?.textContent).toBe('Dec 17, 2026');
  });

  it('labels a half-open interval across a DST change with each end in its own offset', async () => {
    const times = await show(
      {
        instant: '2026-03-28T23:00:00Z',
        until: '2026-03-29T22:00:00Z',
        variant: 'interval',
        showZone: true,
      },
      'Europe/Berlin',
    );
    expect(times.map((time) => time.textContent)).toStrictEqual([
      'Mar 29, 2026, 12:00 AM GMT+1',
      'Mar 30, 2026, 12:00 AM GMT+2',
    ]);
    expect(rendered?.container.textContent).toBe(
      'from Mar 29, 2026, 12:00 AM GMT+1 until Mar 30, 2026, 12:00 AM GMT+2 (not included)',
    );
  });

  it('shows relative time with the absolute time for assistive technology', async () => {
    const now = Date.parse(INSTANT) + 5 * 60_000;
    const [time] = await show({ instant: INSTANT, variant: 'relative', now }, 'Europe/Berlin');
    expect(time?.title).toBe('Dec 16, 2026, 10:30 AM GMT+1');
    expect(time?.textContent).toBe('5 minutes ago, Dec 16, 2026, 10:30 AM GMT+1');
    expect(time?.dateTime).toBe('2026-12-16T09:30:00.000Z');
  });
});
