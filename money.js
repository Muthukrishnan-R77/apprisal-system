'use strict';
/**
 * Decimal-safe money arithmetic (pure functions, no dependencies).
 *
 * JavaScript numbers are binary floating point: 1.005 is stored as 1.00499999999999989..., so the usual
 * Math.round(v * 100) / 100 gives 1.00 instead of 1.01, and adding 0.1 + 0.2 gives 0.30000000000000004.
 * Every salary figure in the application is rounded and summed through this file so that:
 *   - rounding is half-up, away from zero, on the DECIMAL value (1.005 -> 1.01, 2.675 -> 2.68, -1.005 -> -1.01);
 *   - totals are summed in whole paise (integers), so a total always equals the sum of the rounded rows shown;
 *   - NaN, Infinity, undefined, null and non-numeric text never enter a calculation (they become null = "not available").
 */

const blank = (v) => v === null || v === undefined || (typeof v === 'string' && v.trim() === '');

/** a finite number, or null. Text such as "12,500.50" is accepted; "abc", NaN and Infinity are not. */
function toNumber(v) {
  if (blank(v)) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'bigint') return Number(v);
  const n = Number(String(v).replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : null;
}

/** true only for a finite number (not a numeric string) */
const isFiniteNumber = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * Round half-up (away from zero) to `dp` decimal places, on the decimal value.
 * toPrecision(15) removes the binary representation error first (1.00499999999999989 -> 1.005), then the
 * decimal point is moved with exponent notation (exact) instead of a multiplication (inexact).
 */
function roundHalfUp(v, dp = 2) {
  const n = toNumber(v);
  if (n === null) return null;
  if (n === 0) return 0;
  const sign = n < 0 ? -1 : 1;
  const a = Number(Math.abs(n).toPrecision(15));
  if (a >= 1e15) return sign * Math.round(a); // far beyond any salary figure; precision is already whole units
  const [mant, exp] = a.toExponential().split('e');
  const shifted = Number(mant + 'e' + (Number(exp) + dp));
  const r = Number(Math.round(shifted) + 'e-' + dp);
  return r === 0 ? 0 : sign * r;
}

const round2 = (v) => roundHalfUp(v, 2);
const roundRupee = (v) => roundHalfUp(v, 0);

/** configured rounding of an increment amount: NONE = to the paisa, RUPEE = whole rupee, TEN = nearest ten rupees */
function roundAmount(v, mode) {
  const n = toNumber(v);
  if (n === null) return null;
  if (mode === 'RUPEE') return roundRupee(n);
  if (mode === 'TEN') { const t = roundHalfUp(n / 10, 0); return t === null ? null : t * 10; }
  return round2(n);
}

/** whole paise (integer) of a money value */
const toPaise = (v) => { const r = round2(v); return r === null ? null : Math.round(r * 100); };

/**
 * Sum of money values in whole paise. Blank / non-numeric values are skipped (callers count them separately);
 * the result is exact to the paisa and never drifts with the number of rows.
 */
function sum(values) {
  let paise = 0;
  for (const v of values) { const p = toPaise(v); if (p !== null) paise += p; }
  return paise / 100;
}

/** a + b - c ... on money values, exact to the paisa; null if any operand is not a number */
function add(...vals) {
  let paise = 0;
  for (const v of vals) { const p = toPaise(v); if (p === null) return null; paise += p; }
  return paise / 100;
}

/** percentage of a base, rounded to the paisa; null when either value is missing */
function pctOf(base, pct) {
  const b = toNumber(base), p = toNumber(pct);
  if (b === null || p === null) return null;
  // the product is formed on decimal-cleaned operands; round2 removes the remaining binary error
  return round2(Number(b.toPrecision(15)) * Number(p.toPrecision(15)) / 100);
}

/** ratio as a percentage with 2 decimals; null when the base is 0 or missing */
function percentChange(from, to) {
  const a = toNumber(from), b = toNumber(to);
  if (a === null || b === null || a === 0) return null;
  return round2(((b - a) / a) * 100);
}

module.exports = { blank, toNumber, isFiniteNumber, roundHalfUp, round2, roundRupee, roundAmount, toPaise, sum, add, pctOf, percentChange };
