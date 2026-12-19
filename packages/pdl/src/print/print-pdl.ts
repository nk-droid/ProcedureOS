import { Document, isMap, isScalar, isSeq, Scalar, type Node, type Pair } from 'yaml';
import { DOCUMENT_FIELDS } from '../schema/document.js';

/**
 * Prints a PDL document as the YAML text an author edits. Parsing the text gives the document back
 * (`parsePdl`), unknown fields included. The database does not keep the order of keys, so the text
 * puts them in reading order: the blocks as the schema lists them, each element's identity first,
 * and its clauses and `x-` extensions last, one line each.
 */

const BLOCK_ORDER: readonly string[] = DOCUMENT_FIELDS;

const ELEMENT_ORDER: readonly string[] = [
  'id',
  'type',
  'name',
  'label',
  'kind',
  'from',
  'to',
  'on',
  'when',
  'default',
  'route',
  'binding',
  'instructions',
  'description',
];

/** Printed on one line each at the end of their element: what it cites and who proposed it. */
const isTrailing = (key: string): boolean => key === 'provenance' || key.startsWith('x-');

const LINE_WIDTH = 100;

const OPTIONS = {
  version: '1.2',
  schema: 'core',
  merge: false,
  // The reader refuses anchors and aliases (S06-DR-004), so repeated objects are written out.
  aliasDuplicateObjects: false,
} as const;
const STYLE = { singleQuote: true, flowCollectionPadding: true } as const;

function rankOf(order: readonly string[], key: string): number {
  if (isTrailing(key)) return order.length + 1;
  const at = order.indexOf(key);
  return at === -1 ? order.length : at;
}

const keyOf = (pair: Pair): string => String(isScalar(pair.key) ? pair.key.value : pair.key);

/** Short maps and lists of plain values read better on one line: `[COMPLETED]`. */
function isShortLeaf(node: Node): boolean {
  if (!isSeq(node) && !isMap(node)) return false;
  const values = isSeq(node) ? node.items : node.items.map((pair) => pair.value);
  if (!values.every((value) => isScalar(value))) return false;
  return JSON.stringify(node.toJSON()).length <= 60;
}

/** One line however long it is: the library only breaks flow collections to fit a line width. */
function onOneLine(value: unknown): string {
  const yaml = new Document(value, OPTIONS);
  if (isMap(yaml.contents) || isSeq(yaml.contents)) yaml.contents.flow = true;
  return yaml.toString({ ...STYLE, lineWidth: 0 }).trimEnd();
}

/** Puts keys in reading order and hands every trailing value to `trail`, which names its line. */
function arrange(node: unknown, order: readonly string[], trail: (value: Node) => string): void {
  if (isSeq(node)) {
    for (const item of node.items) arrange(item, ELEMENT_ORDER, trail);
    return;
  }
  if (!isMap(node)) return;
  // Array.prototype.sort is stable: keys without a place keep the order they came in.
  node.items.sort((a, b) => rankOf(order, keyOf(a)) - rankOf(order, keyOf(b)));
  for (const pair of node.items) {
    const value = pair.value;
    if (!isSeq(value) && !isMap(value)) continue;
    if (isTrailing(keyOf(pair))) pair.value = new Scalar(trail(value));
    else if (isShortLeaf(value)) value.flow = true;
    else arrange(value, ELEMENT_ORDER, trail);
  }
}

export function printPdl(document: Readonly<Record<string, unknown>>): string {
  const yaml = new Document(document, OPTIONS);
  // Trailing values are printed on their own and put in afterwards, where a name stood for them.
  const source = JSON.stringify(document);
  let name = 'oneLine';
  while (source.includes(name)) name += 'x';
  const lines: string[] = [];
  arrange(yaml.contents, BLOCK_ORDER, (value) => {
    lines.push(onOneLine(value.toJSON()));
    return `${name}${String(lines.length - 1)}`;
  });
  if (isMap(yaml.contents)) {
    for (const pair of yaml.contents.items) {
      const value = pair.value;
      if ((isMap(value) || isSeq(value)) && value.flow !== true) {
        (pair.key as { spaceBefore?: boolean }).spaceBefore = true;
      }
    }
  }
  return yaml
    .toString({ ...STYLE, lineWidth: LINE_WIDTH })
    .replace(new RegExp(`${name}(\\d+)$`, 'gm'), (_whole, at: string) => lines[Number(at)] ?? '');
}
