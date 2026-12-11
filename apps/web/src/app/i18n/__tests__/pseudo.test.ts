import { createIntl } from 'react-intl';
import { describe, expect, it } from 'vitest';
import { compileCatalog } from '../../../../vite-plugins/messages.js';
import { EN_MESSAGES } from '../messages.js';
import { accent, pseudoLocalize, pseudoLocalizeMessage } from '../pseudo.js';

function render(message: string, values: Record<string, unknown> = {}): unknown {
  const compiled = compileCatalog(JSON.stringify({ m: message }), 'test.json')['m'] ?? [];
  const intl = createIntl({ locale: 'en', messages: { m: pseudoLocalizeMessage(compiled) } });
  return intl.formatMessage({ id: 'm' }, values as Record<string, string>);
}

describe('en-XA pseudo-locale (S17-DR-066)', () => {
  it('accents letters and leaves everything else alone', () => {
    expect(accent('Save 2 items!')).toBe('Šáṽé 2 îţéɱš!');
  });

  it('brackets the message and pads it by about 30 %', () => {
    expect(render('Overview')).toBe('[Öṽéŕṽîéŵ ~~~]');
  });

  it('keeps placeholders, plurals and tags working', () => {
    expect(render('Hello {name}', { name: 'Ada' })).toBe('[Ĥéļļö Ada ~~]');
    expect(render('{count, plural, one {# step} other {# steps}}', { count: 2 })).toBe(
      '[2 šţéþš ~~]',
    );
    expect(
      render('Read <b>this</b>', { b: (chunks: string[]) => chunks.join('').toUpperCase() }),
    ).toBe('[Ŕéáð ŢĤÎŠ ~~~]');
  });

  it('transforms every catalog message', () => {
    const pseudo = pseudoLocalize(EN_MESSAGES);
    expect(Object.keys(pseudo)).toStrictEqual(Object.keys(EN_MESSAGES));
    expect(Object.values(pseudo).every((message) => message.length >= 2)).toBe(true);
  });
});
