// Small immutable complex-number helpers. Hot loops (the moment-method fill and
// the LU solve) use split Float64Arrays instead; these are for readable tool code.

export interface Complex {
  readonly re: number;
  readonly im: number;
}

export const c = (re: number, im = 0): Complex => ({ re, im });
export const ZERO = c(0, 0);
export const ONE = c(1, 0);
export const J = c(0, 1);

export const add = (a: Complex, b: Complex): Complex => c(a.re + b.re, a.im + b.im);
export const sub = (a: Complex, b: Complex): Complex => c(a.re - b.re, a.im - b.im);
export const mul = (a: Complex, b: Complex): Complex =>
  c(a.re * b.re - a.im * b.im, a.re * b.im + a.im * b.re);
export const scale = (a: Complex, s: number): Complex => c(a.re * s, a.im * s);
export const conj = (a: Complex): Complex => c(a.re, -a.im);
export const abs = (a: Complex): number => Math.hypot(a.re, a.im);
export const arg = (a: Complex): number => Math.atan2(a.im, a.re);
export const neg = (a: Complex): Complex => c(-a.re, -a.im);

export function div(a: Complex, b: Complex): Complex {
  // Smith's algorithm: avoids overflow when |b| is very large or small.
  if (Math.abs(b.re) >= Math.abs(b.im)) {
    if (b.re === 0 && b.im === 0) return c(NaN, NaN);
    const r = b.im / b.re;
    const d = b.re + b.im * r;
    return c((a.re + a.im * r) / d, (a.im - a.re * r) / d);
  }
  const r = b.re / b.im;
  const d = b.re * r + b.im;
  return c((a.re * r + a.im) / d, (a.im * r - a.re) / d);
}

export const inv = (a: Complex): Complex => div(ONE, a);
export const expj = (theta: number): Complex => c(Math.cos(theta), Math.sin(theta));

export function exp(a: Complex): Complex {
  const m = Math.exp(a.re);
  return c(m * Math.cos(a.im), m * Math.sin(a.im));
}

export function sqrt(a: Complex): Complex {
  const r = abs(a);
  if (r === 0) return ZERO;
  const re = Math.sqrt((r + a.re) / 2);
  const im = Math.sign(a.im || 1) * Math.sqrt(Math.max(0, (r - a.re) / 2));
  return c(re, im);
}

export function tanh(a: Complex): Complex {
  // tanh(x+iy) = (sinh 2x + i sin 2y) / (cosh 2x + cos 2y), stable for large x.
  const x2 = 2 * a.re;
  const y2 = 2 * a.im;
  if (x2 > 40) return c(1, 0);
  if (x2 < -40) return c(-1, 0);
  const d = Math.cosh(x2) + Math.cos(y2);
  return c(Math.sinh(x2) / d, Math.sin(y2) / d);
}

export const polar = (mag: number, phase: number): Complex => c(mag * Math.cos(phase), mag * Math.sin(phase));

/** Parallel combination of two impedances. */
export const par = (a: Complex, b: Complex): Complex => div(mul(a, b), add(a, b));

/** Reflection coefficient of load z into reference impedance z0 (real). */
export const gamma = (z: Complex, z0: number): Complex => div(sub(z, c(z0)), add(z, c(z0)));

export function vswr(g: Complex): number {
  const m = abs(g);
  return m >= 1 ? Infinity : (1 + m) / (1 - m);
}

export function fmt(z: Complex, digits = 2): string {
  const s = z.im < 0 ? '−' : '+';
  return `${z.re.toFixed(digits)} ${s} j${Math.abs(z.im).toFixed(digits)}`;
}
