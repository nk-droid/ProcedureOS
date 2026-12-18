import { describe, expect, it } from 'vitest';
import { designTokenThemes } from './designTokens.js';
import { compileCatalog, precompiledMessages } from './messages.js';

describe('compileCatalog', () => {
  it('compiles each message to the ICU AST', () => {
    const compiled = compileCatalog(
      JSON.stringify({ 'pos.a.b': 'Hi {name}', 'pos.a.c': 'Plain' }),
      'en.json',
    );
    expect(compiled['pos.a.b']).toStrictEqual([
      { type: 0, value: 'Hi ' },
      { type: 1, value: 'name' },
    ]);
    expect(compiled['pos.a.c']).toStrictEqual([{ type: 0, value: 'Plain' }]);
  });

  it('fails with the key of an invalid message', () => {
    expect(() => compileCatalog(JSON.stringify({ 'pos.a.bad': 'Hi {name' }), 'en.json')).toThrow(
      /en\.json: pos\.a\.bad is not a valid ICU message/,
    );
  });

  it('adds shared messages and rejects a key defined twice', () => {
    const compiled = compileCatalog(JSON.stringify({ 'pos.a.b': 'App' }), 'en.json', {
      'pos.kit.c': 'Kit {n}',
    });
    expect(Object.keys(compiled)).toStrictEqual(['pos.a.b', 'pos.kit.c']);
    expect(() =>
      compileCatalog(JSON.stringify({ 'pos.a.b': 'App' }), 'en.json', { 'pos.a.b': 'Kit' }),
    ).toThrow(/en\.json: also defined by ui-kit: pos\.a\.b/);
  });

  it.each([['[]'], ['"text"'], ['{"pos.a.b": 1}']])('rejects the catalog %s', (source) => {
    expect(() => compileCatalog(source, 'en.json')).toThrow(/en\.json/);
  });
});

describe('precompiledMessages', () => {
  const plugin = precompiledMessages(() => Promise.resolve({ 'pos.kit.c': 'y' }));
  const transform = plugin.transform as (
    code: string,
    id: string,
  ) => Promise<{ code: string } | null>;

  it('transforms message catalogs only, merging the shared messages into English', async () => {
    expect(await transform('{"pos.a.b":"x"}', '/app/src/main.json')).toBeNull();
    expect(
      await transform('{"pos.a.b":"x"}', '/app/src/i18n/messages/en.json?import'),
    ).toStrictEqual({
      code: '{"pos.a.b":[{"type":0,"value":"x"}],"pos.kit.c":[{"type":0,"value":"y"}]}',
      map: null,
    });
    expect(await transform('{"pos.a.b":"x"}', '/app/src/i18n/messages/de.json')).toStrictEqual({
      code: '{"pos.a.b":[{"type":0,"value":"x"}]}',
      map: null,
    });
  });
});

describe('designTokenThemes', () => {
  it('serves the light and dark colour, spacing, typography and shape themes as CSS', () => {
    const css = designTokenThemes();
    for (const selector of [
      'html[data-color-mode="light"][data-theme~="light:light"]',
      'html[data-color-mode="dark"][data-theme~="dark:dark"]',
      'html[data-theme~="spacing:spacing"]',
      'html[data-theme~="typography:typography"]',
      'html[data-theme~="shape:shape"]',
    ]) {
      expect(css).toContain(selector);
    }
    expect(css).toMatch(/--ds-space-100:/);
  });
});
