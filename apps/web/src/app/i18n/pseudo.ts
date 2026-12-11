import type { MessageFormatElement } from 'react-intl';
import type { MessageCatalog, MessageId } from './messages.js';

/**
 * `en-XA` pseudo-locale (S17-DR-066): accented Latin letters and about 30 % expansion inside
 * brackets, so untranslated text and clipped layouts stand out. Derived from the compiled English
 * AST: only literal text changes; placeholders, plural and select branches and tags keep their
 * structure.
 */
const ACCENTED: Readonly<Record<string, string>> = {
  a: 'á',
  b: 'ƀ',
  c: 'ç',
  d: 'ð',
  e: 'é',
  f: 'ƒ',
  g: 'ĝ',
  h: 'ĥ',
  i: 'î',
  j: 'ĵ',
  k: 'ķ',
  l: 'ļ',
  m: 'ɱ',
  n: 'ñ',
  o: 'ö',
  p: 'þ',
  q: 'ǫ',
  r: 'ŕ',
  s: 'š',
  t: 'ţ',
  u: 'û',
  v: 'ṽ',
  w: 'ŵ',
  x: 'ẋ',
  y: 'ý',
  z: 'ž',
  A: 'Å',
  B: 'Ɓ',
  C: 'Ç',
  D: 'Ð',
  E: 'É',
  F: 'Ƒ',
  G: 'Ĝ',
  H: 'Ĥ',
  I: 'Î',
  J: 'Ĵ',
  K: 'Ķ',
  L: 'Ļ',
  M: 'Ṁ',
  N: 'Ñ',
  O: 'Ö',
  P: 'Þ',
  Q: 'Ǫ',
  R: 'Ŕ',
  S: 'Š',
  T: 'Ţ',
  U: 'Û',
  V: 'Ṽ',
  W: 'Ŵ',
  X: 'Ẋ',
  Y: 'Ý',
  Z: 'Ž',
};

/**
 * The ICU AST element kind. Only its type is imported: the parser's `TYPE` enum stays out of the
 * bundle, so the literal kind (0) is named here.
 */
type ElementKind = MessageFormatElement['type'];
// eslint-disable-next-line @typescript-eslint/no-unsafe-enum-assignment -- TYPE.literal is 0; importing the enum value would bundle the parser
const LITERAL = 0 as ElementKind;

/** Plural/select elements carry `options`, tags carry `children`. */
type Element = {
  readonly type: ElementKind;
  readonly value?: unknown;
  readonly options?: Readonly<Record<string, { readonly value: readonly Element[] }>>;
  readonly children?: readonly Element[];
};

export function accent(text: string): string {
  return Array.from(text, (char) => ACCENTED[char] ?? char).join('');
}

/** Visible text length; a plural or select counts its longest branch. */
function literalLength(elements: readonly Element[]): number {
  return elements.reduce((sum, element) => {
    if (element.type === LITERAL && typeof element.value === 'string')
      return sum + element.value.length;
    if (element.children !== undefined) return sum + literalLength(element.children);
    if (element.options !== undefined) {
      const branches = Object.values(element.options).map((option) => literalLength(option.value));
      return sum + Math.max(0, ...branches);
    }
    return sum;
  }, 0);
}

function transform(elements: readonly Element[]): Element[] {
  return elements.map((element) => {
    if (element.type === LITERAL && typeof element.value === 'string') {
      return { ...element, value: accent(element.value) };
    }
    if (element.options !== undefined) {
      const options = Object.fromEntries(
        Object.entries(element.options).map(([key, option]) => [
          key,
          { ...option, value: transform(option.value) },
        ]),
      );
      return { ...element, options };
    }
    if (element.children !== undefined)
      return { ...element, children: transform(element.children) };
    return element;
  });
}

export function pseudoLocalizeMessage(
  message: readonly MessageFormatElement[],
): MessageFormatElement[] {
  const elements = message as unknown as readonly Element[];
  const padding = '~'.repeat(Math.ceil(literalLength(elements) * 0.3));
  const wrapped: Element[] = [
    { type: LITERAL, value: '[' },
    ...transform(elements),
    { type: LITERAL, value: padding === '' ? ']' : ` ${padding}]` },
  ];
  return wrapped as MessageFormatElement[];
}

export function pseudoLocalize(catalog: MessageCatalog): MessageCatalog {
  return Object.fromEntries(
    Object.entries(catalog).map(([key, message]) => [key, pseudoLocalizeMessage(message)]),
  ) as Record<MessageId, MessageFormatElement[]>;
}
