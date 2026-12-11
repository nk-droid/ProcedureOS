import type { ReactElement } from 'react';
import { render } from '@testing-library/react';
import type { RenderResult } from '@testing-library/react';
import { IntlProvider } from 'react-intl';
import { UI_KIT_MESSAGES_EN } from '../src/i18n/messages.en.js';
import { STORY_MESSAGES_EN } from '../src/stories/messages.js';

/**
 * Renders under the same provider shape the app uses: English catalog, UTC zone. A missing
 * message throws, so a component that formats an unknown key fails its test.
 */
export function renderWithIntl(
  ui: ReactElement,
  messages: Readonly<Record<string, string>> = {},
): RenderResult {
  return render(
    <IntlProvider
      locale="en"
      timeZone="UTC"
      messages={{ ...UI_KIT_MESSAGES_EN, ...STORY_MESSAGES_EN, ...messages }}
      onError={(error) => {
        throw error;
      }}
    >
      {ui}
    </IntlProvider>,
  );
}
