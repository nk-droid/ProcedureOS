import { Document, isMap, isScalar, isSeq, type Node, type Pair } from 'yaml';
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

function arrange(node: unknown, order: readonly string[]): void {
  if (isSeq(node)) {
    for (const item of node.items) arrange(item, ELEMENT_ORDER);
    return;
  }
  if (!isMap(node)) return;
  // Array.prototype.sort is stable: keys without a place keep the order they came in.
  node.items.sort((a, b) => rankOf(order, keyOf(a)) - rankOf(order, keyOf(b)));
  for (const pair of node.items) {
    const value = pair.value;
    if (isSeq(value) || isMap(value)) {
      if (isTrailing(keyOf(pair)) || isShortLeaf(value)) value.flow = true;
      else arrange(value, ELEMENT_ORDER);
    }
  }
}

export function printPdl(document: Readonly<Record<string, unknown>>): string {
  const yaml = new Document(document, {
    version: '1.2',
    schema: 'core',
    merge: false,
    // The reader refuses anchors and aliases (S06-DR-004), so repeated objects are written out.
    aliasDuplicateObjects: false,
  });
  arrange(yaml.contents, BLOCK_ORDER);
  if (isMap(yaml.contents)) {
    for (const pair of yaml.contents.items) {
      const value = pair.value;
      if ((isMap(value) || isSeq(value)) && value.flow !== true) {
        (pair.key as { spaceBefore?: boolean }).spaceBefore = true;
      }
    }
  }
  return yaml.toString({ lineWidth: LINE_WIDTH, singleQuote: true, flowCollectionPadding: true });
}
