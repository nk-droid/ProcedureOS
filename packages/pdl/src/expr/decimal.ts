import { Decimal as DecimalJs } from 'decimal.js';

/**
 * Decimal arithmetic (S06-DR-031): precision 34, ROUND_HALF_EVEN, canonical strings without
 * exponent or trailing zeros. No binary floating point in PDL semantics.
 */
export const Decimal = DecimalJs.clone({
  precision: 34,
  rounding: DecimalJs.ROUND_HALF_EVEN,
  toExpNeg: -9e15,
  toExpPos: 9e15,
  crypto: false,
});
export type Decimal = InstanceType<typeof Decimal>;

/** Plain decimal text accepted by `decimal('…')` and decimal bindings. */
export const DECIMAL_TEXT = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;

/** Largest decimal exponent kept; beyond it a result is a numeric overflow. */
export const DECIMAL_MAX_EXPONENT = 1_000;

/** Canonical text: no exponent, no trailing fraction zeros, `0` for zero. */
export function canonicalDecimal(value: Decimal): string {
  if (value.isZero()) return '0';
  const text = value.toFixed();
  return text.includes('.') ? text.replace(/\.?0+$/, '') : text;
}

/** Parses canonical-or-plain decimal text (no exponent); null when malformed. */
export function parseDecimal(text: string): Decimal | null {
  return DECIMAL_TEXT.test(text) ? new Decimal(text) : null;
}

/** Whether a result is within the supported magnitude. */
export function decimalInRange(value: Decimal): boolean {
  return value.isZero() || Math.abs(value.e) <= DECIMAL_MAX_EXPONENT;
}
