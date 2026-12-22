// Special functions used across the tools. Each one is checked against
// published values in tests/unit/core.test.ts.

/** Complementary error function. Chebyshev fit (Numerical Recipes erfcc),
 *  fractional error below 1.2e-7 everywhere. */
export function erfc(x: number): number {
  const z = Math.abs(x);
  const t = 1 / (1 + 0.5 * z);
  const r =
    t *
    Math.exp(
      -z * z -
        1.26551223 +
        t *
          (1.00002368 +
            t *
              (0.37409196 +
                t *
                  (0.09678418 +
                    t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))),
    );
  return x >= 0 ? r : 2 - r;
}

export const erf = (x: number): number => 1 - erfc(x);

/** Gaussian tail probability Q(x) = P(N(0,1) > x). */
export const qfunc = (x: number): number => 0.5 * erfc(x / Math.SQRT2);

/** Inverse of Q by bisection on log Q (monotone), good to ~1e-10 in x. */
export function qinv(p: number): number {
  if (!(p > 0 && p < 1)) throw new RangeError('qinv needs 0 < p < 1');
  let lo = -40;
  let hi = 40;
  for (let i = 0; i < 200; i++) {
    const mid = 0.5 * (lo + hi);
    if (qfunc(mid) > p) lo = mid;
    else hi = mid;
    if (hi - lo < 1e-12) break;
  }
  return 0.5 * (lo + hi);
}

/** Exponentially scaled modified Bessel function I0(x)·e^{-|x|} (A&S 9.8.1–9.8.2). */
export function i0e(x: number): number {
  const ax = Math.abs(x);
  if (ax < 3.75) {
    const y = (x / 3.75) ** 2;
    const i0 =
      1 + y * (3.5156229 + y * (3.0899424 + y * (1.2067492 + y * (0.2659732 + y * (0.0360768 + y * 0.0045813)))));
    return i0 * Math.exp(-ax);
  }
  const y = 3.75 / ax;
  return (
    (0.39894228 +
      y *
        (0.01328592 +
          y * (0.00225319 + y * (-0.00157565 + y * (0.00916281 + y * (-0.02057706 + y * (0.02635537 + y * (-0.01647633 + y * 0.00392377)))))))) /
    Math.sqrt(ax)
  );
}

/** Gauss–Legendre nodes and weights on [-1, 1] (Newton on Legendre polynomials). */
export function gaussLegendre(n: number): { x: Float64Array; w: Float64Array } {
  const x = new Float64Array(n);
  const w = new Float64Array(n);
  const m = Math.floor((n + 1) / 2);
  for (let i = 0; i < m; i++) {
    let z = Math.cos((Math.PI * (i + 0.75)) / (n + 0.5));
    let pp = 0;
    for (let it = 0; it < 100; it++) {
      let p1 = 1;
      let p2 = 0;
      for (let j = 1; j <= n; j++) {
        const p3 = p2;
        p2 = p1;
        p1 = ((2 * j - 1) * z * p2 - (j - 1) * p3) / j;
      }
      pp = (n * (z * p1 - p2)) / (z * z - 1);
      const z1 = z;
      z = z1 - p1 / pp;
      if (Math.abs(z - z1) < 1e-15) break;
    }
    x[i] = -z;
    x[n - 1 - i] = z;
    w[i] = 2 / ((1 - z * z) * pp * pp);
    w[n - 1 - i] = w[i]!;
  }
  return { x, w };
}

const GL32 = gaussLegendre(32);

/** Integrate f over [a, b] with `panels` 32-point Gauss–Legendre panels. */
export function integrate(f: (x: number) => number, a: number, b: number, panels = 8): number {
  let s = 0;
  const h = (b - a) / panels;
  for (let p = 0; p < panels; p++) {
    const mid = a + (p + 0.5) * h;
    for (let i = 0; i < 32; i++) s += GL32.w[i]! * f(mid + 0.5 * h * GL32.x[i]!);
  }
  return s * 0.5 * h;
}

/** Marcum Q-function Q1(a, b): probability that a Rice variable with
 *  non-centrality a (unit noise) exceeds b. Direct numerical integration of
 *  the Rice density using the scaled Bessel function. */
export function marcumQ1(a: number, b: number): number {
  if (a < 0 || b < 0) throw new RangeError('marcumQ1 needs a, b >= 0');
  if (b === 0) return 1;
  if (a === 0) return Math.exp(-(b * b) / 2);
  // Integrand x·exp(-(x²+a²)/2)·I0(ax) = x·exp(-(x-a)²/2)·i0e(ax).
  const f = (x: number) => x * Math.exp(-((x - a) ** 2) / 2) * i0e(a * x);
  const upper = Math.max(a, b) + 12;
  // Integrate whichever side is shorter, for accuracy far in either tail.
  if (b < a) {
    const lower = integrate(f, 0, b, 16);
    return Math.min(1, Math.max(0, 1 - lower));
  }
  return Math.min(1, Math.max(0, integrate(f, b, upper, 16)));
}

/** Chebyshev polynomial T_n(x) valid for any real x. */
export function chebT(n: number, x: number): number {
  if (Math.abs(x) <= 1) return Math.cos(n * Math.acos(x));
  const s = x > 0 ? 1 : n % 2 === 0 ? 1 : -1;
  return s * Math.cosh(n * Math.acosh(Math.abs(x)));
}

/** ITU-R P.526 single knife-edge diffraction loss J(v) in dB (approximation
 *  eq. 31, valid for v > -0.78; zero below). */
export function knifeEdgeLoss(v: number): number {
  if (v <= -0.78) return 0;
  return 6.9 + 20 * Math.log10(Math.sqrt((v - 0.1) ** 2 + 1) + v - 0.1);
}

export const db10 = (x: number): number => 10 * Math.log10(x);
export const db20 = (x: number): number => 20 * Math.log10(x);
export const undb10 = (d: number): number => 10 ** (d / 10);
export const undb20 = (d: number): number => 10 ** (d / 20);
