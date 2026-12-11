import { createRequire } from 'node:module';
import { basename } from 'node:path';
import { parse } from '@formatjs/icu-messageformat-parser';
import type { MessageFormatElement } from '@formatjs/icu-messageformat-parser';
import type { Plugin } from 'vite';

/**
 * Precompiled UI messages (S17-DR-062): every catalog under `src/i18n/messages/` is compiled to
 * the ICU AST at build time (the `formatjs compile --ast` output), so the bundle needs no ICU
 * parser. An invalid message fails the build with its key.
 *
 * The English catalog also receives the ui-kit messages (`@procedureos/ui-kit/messages`): ui-kit
 * renders through react-intl with its own keys, and production builds cannot parse a component's
 * default text at run time. A key lives in exactly one of the two catalogs; a duplicate fails.
 */
const CATALOG = /[\\/]src[\\/]i18n[\\/]messages[\\/][^\\/]+\.json$/;
/** The catalog the shared (ui-kit) messages join: they are English only. */
const SHARED_MESSAGES_CATALOG = 'en.json';

export type MessageSource = Readonly<Record<string, string>>;

export function compileCatalog(
  source: string,
  file: string,
  shared: MessageSource = {},
): Record<string, MessageFormatElement[]> {
  const raw: unknown = JSON.parse(source);
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(`${file}: a message catalog must be a JSON object`);
  }
  const duplicates = Object.keys(raw).filter((key) => Object.hasOwn(shared, key));
  if (duplicates.length > 0) {
    throw new Error(`${file}: also defined by ui-kit: ${duplicates.join(', ')}`);
  }
  const compiled: Record<string, MessageFormatElement[]> = {};
  for (const [key, message] of Object.entries({ ...raw, ...shared })) {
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

/** ui-kit's English messages, from its build output (turbo builds ui-kit first). */
export async function uiKitMessages(): Promise<MessageSource> {
  const { UI_KIT_MESSAGES_EN } = await import('@procedureos/ui-kit/messages');
  return UI_KIT_MESSAGES_EN;
}

export function precompiledMessages(
  loadShared: () => Promise<MessageSource> = uiKitMessages,
): Plugin {
  let shared: Promise<MessageSource> | undefined;
  return {
    name: 'pos-precompiled-messages',
    enforce: 'pre',
    async transform(code, id) {
      const [file = ''] = id.split('?');
      if (!CATALOG.test(file)) return null;
      const extra =
        basename(file) === SHARED_MESSAGES_CATALOG ? await (shared ??= loadShared()) : {};
      return { code: JSON.stringify(compileCatalog(code, file, extra)), map: null };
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
