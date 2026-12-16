import { createRequire } from 'node:module';
import { forwardRef } from 'react';
import { describe, expect, it } from 'vitest';
import { cjsDefault } from './cjsDefault.js';
import { STATUS_ICONS } from './statusIcons.js';

const require = createRequire(import.meta.url);

describe('cjsDefault', () => {
  it('passes a component through', () => {
    const Icon = () => null;
    expect(cjsDefault(Icon)).toBe(Icon);
  });

  it('passes a forwardRef component through (an object without `default`)', () => {
    const Icon = forwardRef(function Icon() {
      return null;
    });
    expect(cjsDefault(Icon)).toBe(Icon);
  });

  it('unwraps the module object a Node-semantics default import yields', () => {
    // What the production bundle hands over for `import CopyIcon from '@atlaskit/icon/core/copy'`.
    const moduleExports = require('@atlaskit/icon/core/copy') as { default: unknown };
    expect(typeof moduleExports).toBe('object');
    const icon = cjsDefault(moduleExports);
    expect(icon).toBe(moduleExports.default);
    expect(icon === null || typeof icon === 'object' ? 'default' in (icon ?? {}) : false).toBe(
      false,
    );
  });
});

describe('STATUS_ICONS', () => {
  it('holds renderable components, never module objects', () => {
    for (const icon of Object.values(STATUS_ICONS)) {
      expect(typeof icon === 'function' || (typeof icon === 'object' && !('default' in icon))).toBe(
        true,
      );
    }
  });
});
