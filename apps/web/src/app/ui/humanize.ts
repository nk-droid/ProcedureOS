import { useCallback } from 'react';
import { isMessageId } from '../i18n/messages.js';
import { useT } from '../i18n/Msg.js';

/*
 * People's words for internal keys (design rule 2): `collectContainment` reads "Collect
 * containment", never the key. A specific key can be renamed in `en.json` as `pos.key.<key>`
 * (e.g. `pos.key.independentQuality`: "Independent quality review"); everything else is split
 * from camelCase, snake_case, kebab-case or SCREAMING_CASE. Show the raw key only inside
 * "Technical details".
 */

/** The last segment of a dotted key: `manufacturing.scoped-supplier-qualification`. */
function lastSegment(key: string): string {
  const parts = key.split('.').filter((part) => part !== '');
  return parts.at(-1) ?? key;
}

/**
 * Splits a key into words and writes it as a sentence: first letter upper case, the rest lower
 * case, acronyms (`NCR`, `CAPA`) kept. Dotted keys use their last segment.
 */
export function humanizeKey(key: string): string {
  const segment = lastSegment(key.trim());
  const screaming = segment === segment.toUpperCase();
  const words = segment
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[\s_-]+/)
    .filter((word) => word !== '')
    .map((word) =>
      !screaming && word.length > 1 && word === word.toUpperCase() ? word : word.toLowerCase(),
    );
  const sentence = words.join(' ');
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

/** The `en.json` id that renames `key`, when one exists. */
export function keyOverrideId(key: string): `pos.key.${string}` | undefined {
  const id = `pos.key.${lastSegment(key.trim())}` as const;
  return isMessageId(id) ? id : undefined;
}

/** `humanizeKey` with the `pos.key.<key>` renames from the message catalog. */
export function useHumanize(): (key: string) => string {
  const t = useT();
  return useCallback(
    (key: string) => {
      const id = keyOverrideId(key);
      return id === undefined ? humanizeKey(key) : t(id as Parameters<typeof t>[0]);
    },
    [t],
  );
}
