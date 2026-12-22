// Two-port (ABCD) and transmission-line helpers shared by the line and matching
// tools (tline, lmatch, stub). Everything works in complex impedances; Smith
// chart paths are returned as reflection coefficients against a real reference.
import { add, c, div, gamma, mul, ONE, ZERO, tanh, inv, type Complex } from './complex.js';

export interface Abcd {
  a: Complex;
  b: Complex;
  c: Complex;
  d: Complex;
}

/** Series impedance z. */
export const seriesZ = (z: Complex): Abcd => ({ a: ONE, b: z, c: ZERO, d: ONE });
/** Shunt admittance y. */
export const shuntY = (y: Complex): Abcd => ({ a: ONE, b: ZERO, c: y, d: ONE });

/** Lossless line of characteristic impedance zc and electrical length theta (rad). */
export function losslessLine(zc: number, theta: number): Abcd {
  const cs = Math.cos(theta);
  const sn = Math.sin(theta);
  return { a: c(cs), b: c(0, zc * sn), c: c(0, sn / zc), d: c(cs) };
}

export function cascade2(p: Abcd, q: Abcd): Abcd {
  return {
    a: add(mul(p.a, q.a), mul(p.b, q.c)),
    b: add(mul(p.a, q.b), mul(p.b, q.d)),
    c: add(mul(p.c, q.a), mul(p.d, q.c)),
    d: add(mul(p.c, q.b), mul(p.d, q.d)),
  };
}

/** Cascade a chain of two-ports listed from the source end to the load end. */
export function cascade(list: Abcd[]): Abcd {
  let m: Abcd = { a: ONE, b: ZERO, c: ZERO, d: ONE };
  for (const p of list) m = cascade2(m, p);
  return m;
}

/** Input impedance of a two-port terminated in zl. */
export const zinAbcd = (m: Abcd, zl: Complex): Complex => div(add(mul(m.a, zl), m.b), add(mul(m.c, zl), m.d));

/** Input impedance of a (possibly lossy) line: Z0 (ZL + Z0 tanh γl)/(Z0 + ZL tanh γl). */
export function lineZin(z0: number, zl: Complex, gl: Complex): Complex {
  const zc = c(z0);
  const x2 = 2 * gl.re;
  const y2 = 2 * gl.im;
  if (Math.abs(x2) > 40) {
    const t = tanh(gl);
    return mul(zc, div(add(zl, mul(zc, t)), add(zc, mul(zl, t))));
  }
  const ch = Math.cosh(x2);
  const cs = Math.cos(y2);
  if (cs >= 0) {
    // tanh = (sinh 2x + j sin 2y)/(cosh 2x + cos 2y): denominator ≥ 1.
    const t = c(Math.sinh(x2) / (ch + cs), Math.sin(y2) / (ch + cs));
    return mul(zc, div(add(zl, mul(zc, t)), add(zc, mul(zl, t))));
  }
  // Near γl = jπ/2 tanh blows up; use coth = (sinh 2x − j sin 2y)/(cosh 2x − cos 2y) instead.
  const k = c(Math.sinh(x2) / (ch - cs), -Math.sin(y2) / (ch - cs));
  return mul(zc, div(add(mul(zl, k), zc), add(mul(zc, k), zl)));
}

/** Γ samples for a series reactance x added gradually to z. */
export function seriesArc(z: Complex, x: number, z0: number, n = 40): { re: number[]; im: number[] } {
  const re: number[] = [];
  const im: number[] = [];
  for (let i = 0; i <= n; i++) {
    const g = gamma(c(z.re, z.im + (x * i) / n), z0);
    re.push(g.re);
    im.push(g.im);
  }
  return { re, im };
}

/** Γ samples for a shunt susceptance b added gradually across z. */
export function shuntArc(z: Complex, b: number, z0: number, n = 40): { re: number[]; im: number[] } {
  const y = inv(z);
  const re: number[] = [];
  const im: number[] = [];
  for (let i = 0; i <= n; i++) {
    const g = gamma(inv(c(y.re, y.im + (b * i) / n)), z0);
    re.push(g.re);
    im.push(g.im);
  }
  return { re, im };
}

/** Γ samples (against z0) along a lossless line of impedance zc, from the load (zl) to electrical length theta. */
export function linePath(zc: number, zl: Complex, theta: number, z0: number, n = 60): { re: number[]; im: number[] } {
  const re: number[] = [];
  const im: number[] = [];
  for (let i = 0; i <= n; i++) {
    const g = gamma(lineZin(zc, zl, c(0, (theta * i) / n)), z0);
    re.push(g.re);
    im.push(g.im);
  }
  return { re, im };
}

/** Γ magnitude in dB as return loss (positive number), capped at 80 dB. */
export const returnLossDb = (g: Complex): number => Math.min(80, -20 * Math.log10(Math.max(1e-12, Math.hypot(g.re, g.im))));

/** Format a complex impedance like "40.00 − j30.00". */
export function zfmt(z: Complex, d = 2): string {
  const s = z.im < 0 ? '−' : '+';
  return `${z.re.toFixed(d).replace('-', '−')} ${s} j${Math.abs(z.im).toFixed(d)}`;
}
