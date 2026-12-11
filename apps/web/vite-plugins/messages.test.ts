import { describe, expect, it } from 'vitest';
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

  it.each([['[]'], ['"text"'], ['{"pos.a.b": 1}']])('rejects the catalog %s', (source) => {
    expect(() => compileCatalog(source, 'en.json')).toThrow(/en\.json/);
  });
});

describe('precompiledMessages', () => {
  const plugin = precompiledMessages();
  const transform = plugin.transform as (code: string, id: string) => { code: string } | null;

  it('transforms message catalogs only', () => {
    expect(transform('{"pos.a.b":"x"}', '/app/src/main.json')).toBeNull();
    expect(transform('{"pos.a.b":"x"}', '/app/src/i18n/messages/en.json?import')).toStrictEqual({
      code: '{"pos.a.b":[{"type":0,"value":"x"}]}',
      map: null,
    });
  });
});
