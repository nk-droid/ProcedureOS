import { createIntl } from 'react-intl';
import type { IntlShape } from 'react-intl';
import { UI_KIT_MESSAGES_EN } from '../src/i18n/messages.en.js';
import { STORY_MESSAGES_EN } from '../src/stories/messages.js';

/** The `renderWithIntl` provider as a plain `IntlShape`, for pure helpers. */
export function testIntl(): IntlShape {
  return createIntl({
    locale: 'en',
    timeZone: 'UTC',
    messages: { ...UI_KIT_MESSAGES_EN, ...STORY_MESSAGES_EN },
    onError: (error) => {
      throw error;
    },
  });
}
