import { createRequire } from 'node:module';
import type { Plugin } from 'vite';

/**
 * Atlassian design token themes as a static style sheet (S17-DR-057). ui-kit styles read
 * `var(--ds-…)` custom properties; `@atlaskit/tokens` ships each theme as a CSS string that
 * `setGlobalTheme()` would inject as an inline `<style>`, which the Custom UI CSP blocks
 * [VERIFY: SPK-01 Q08]. This plugin loads that text in place of the placeholder
 * `src/app/ui/design-tokens.css`, so the build emits it in the entry's external style sheet. Each
 * `index.html` selects the themes with `data-theme` and `data-color-mode` on `<html>`: light and
 * dark colour themes both ship, light is the default, and the startup call to the Forge view's
 * `theme.enable()` lets the host switch `data-color-mode` to Jira's theme [VERIFY: SPK-01].
 */
const PLACEHOLDER = /[\\/]src[\\/]app[\\/]ui[\\/]design-tokens\.css$/;

/** Theme artifacts, in cascade order; each is a module whose default export is CSS text. */
const THEMES = [
  'atlassian-light',
  'atlassian-dark',
  'atlassian-spacing',
  'atlassian-typography',
  'atlassian-shape',
];

export function designTokenThemes(): string {
  const require = createRequire(import.meta.url);
  return THEMES.map((theme) => {
    const module = require(`@atlaskit/tokens/dist/cjs/artifacts/themes/${theme}.js`) as {
      default?: unknown;
    };
    if (typeof module.default !== 'string') {
      throw new Error(`@atlaskit/tokens theme ${theme} is not a CSS string`);
    }
    return module.default;
  }).join('\n');
}

export function designTokens(): Plugin {
  return {
    name: 'pos-design-tokens',
    enforce: 'pre',
    load(id) {
      const [file = ''] = id.split('?');
      return PLACEHOLDER.test(file) ? designTokenThemes() : null;
    },
  };
}
