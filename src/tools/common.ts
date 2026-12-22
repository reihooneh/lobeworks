// Small helpers shared by tool modules.
import type { Metric } from './types.js';

export const fx = (v: number, d = 2): string => {
  if (!Number.isFinite(v)) return v > 0 ? '∞' : v < 0 ? '−∞' : '—';
  if (Math.abs(v) < 1e-9) v = 0;
  const s = Math.abs(v) >= 1e6 || (Math.abs(v) < 1e-3 && v !== 0) ? v.toExponential(d) : v.toFixed(d);
  return s.replace('-', '−');
};

export const metric = (label: string, value: number | string, unit?: string, hint?: string, digits = 2): Metric => ({
  label,
  value: typeof value === 'number' ? fx(value, digits) : value,
  ...(unit ? { unit } : {}),
  ...(hint ? { hint } : {}),
});

export const linspace = (a: number, b: number, n: number): number[] =>
  Array.from({ length: n }, (_, i) => (n === 1 ? a : a + ((b - a) * i) / (n - 1)));

export const logspace = (a: number, b: number, n: number): number[] =>
  linspace(Math.log10(a), Math.log10(b), n).map((e) => 10 ** e);

/** Standard E-series preferred values. */
const E12 = [1.0, 1.2, 1.5, 1.8, 2.2, 2.7, 3.3, 3.9, 4.7, 5.6, 6.8, 8.2];
const E24 = [1.0, 1.1, 1.2, 1.3, 1.5, 1.6, 1.8, 2.0, 2.2, 2.4, 2.7, 3.0, 3.3, 3.6, 3.9, 4.3, 4.7, 5.1, 5.6, 6.2, 6.8, 7.5, 8.2, 9.1];

export function nearestE(v: number, series: 'E12' | 'E24' = 'E24'): number {
  if (!(v > 0) || !Number.isFinite(v)) return v;
  const s = series === 'E12' ? E12 : E24;
  const dec = Math.floor(Math.log10(v));
  let best = v;
  let bestErr = Infinity;
  for (const d of [dec - 1, dec, dec + 1]) {
    for (const m of s) {
      const c = m * 10 ** d;
      const err = Math.abs(Math.log(c / v));
      if (err < bestErr) {
        bestErr = err;
        best = c;
      }
    }
  }
  return Number(best.toPrecision(3));
}

/** Engineering notation with SI prefix, e.g. 4.7e-9 F → "4.70 nF". */
export function si(v: number, unit: string, digits = 3): string {
  if (v === 0) return `0 ${unit}`;
  if (!Number.isFinite(v)) return '—';
  const prefixes: [number, string][] = [
    [1e12, 'T'], [1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n'], [1e-12, 'p'], [1e-15, 'f'],
  ];
  const a = Math.abs(v);
  for (const [s, p] of prefixes) {
    if (a >= s * 0.9995) return `${(v / s).toPrecision(digits).replace('-', '−')} ${p}${unit}`;
  }
  return `${v.toExponential(2)} ${unit}`;
}
