import { createRequire } from 'node:module';
import { parse } from '@formatjs/icu-messageformat-parser';
import type { MessageFormatElement } from '@formatjs/icu-messageformat-parser';
import type { Plugin } from 'vite';

/**
 * Precompiled UI messages (S17-DR-062): every catalog under `src/i18n/messages/` is compiled to
 * the ICU AST at build time (the `formatjs compile --ast` output), so the bundle needs no ICU
 * parser. An invalid message fails the build with its key.
 */
const CATALOG = /[\\/]src[\\/]i18n[\\/]messages[\\/][^\\/]+\.json$/;

export function compileCatalog(
  source: string,
  file: string,
): Record<string, MessageFormatElement[]> {
  const raw: unknown = JSON.parse(source);
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(`${file}: a message catalog must be a JSON object`);
  }
  const compiled: Record<string, MessageFormatElement[]> = {};
  for (const [key, message] of Object.entries(raw)) {
    if (typeof message !== 'string') throw new Error(`${file}: ${key} is not a string`);
    try {
      compiled[key] = parse(message);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`${file}: ${key} is not a valid ICU message (${reason})`, { cause: error });
    }
  }
  return compiled;
}

export function precompiledMessages(): Plugin {
  return {
    name: 'pos-precompiled-messages',
    enforce: 'pre',
    transform(code, id) {
      const [file = ''] = id.split('?');
      if (!CATALOG.test(file)) return null;
      return { code: JSON.stringify(compileCatalog(code, file)), map: null };
    },
  };
}

/**
 * Production bundles resolve the parser package to its parser-free entry: messages are already
 * ASTs, so `intl-messageformat` never parses at run time.
 */
export function withoutRuntimeParser(): { find: RegExp; replacement: string } {
  const require = createRequire(import.meta.url);
  return {
    find: /^@formatjs\/icu-messageformat-parser$/,
    replacement: require.resolve('@formatjs/icu-messageformat-parser/no-parser.js'),
  };
}
