import { describe, it, expect } from 'vitest';
import { erfc, qfunc, qinv, marcumQ1, i0e, gaussLegendre, integrate, chebT, knifeEdgeLoss } from '../../src/core/special.js';
import { brent, goldenMin, nelderMead, differentialEvolution } from '../../src/core/optimise.js';
import { cmatrix, cvector, luDecompose, luSolve, matVec, solveReal } from '../../src/core/linalg.js';
import { c, div, mul, sqrt, tanh, gamma, vswr } from '../../src/core/complex.js';
import { Rng, wilson } from '../../src/core/rng.js';

describe('special functions', () => {
  it('erfc matches published values', () => {
    expect(erfc(0)).toBeCloseTo(1, 7);
    expect(erfc(1) / 0.157299207050285).toBeCloseTo(1, 6);
    expect(erfc(3) / 2.20904969985854e-5).toBeCloseTo(1, 6);
    expect(erfc(-1)).toBeCloseTo(1.842700792949715, 6);
  });
  it('Q and its inverse', () => {
    expect(qfunc(1.959964)).toBeCloseTo(0.025, 6);
    expect(qinv(1e-6)).toBeCloseTo(4.753424, 4);
  });
  it('Marcum Q against closed forms and symmetry identity', () => {
    expect(marcumQ1(0, 2)).toBeCloseTo(Math.exp(-2), 9);
    // Q1(a,a) = ½[1 + e^{-a²} I0(a²)]
    const a = 1.7;
    expect(marcumQ1(a, a)).toBeCloseTo(0.5 * (1 + i0e(a * a)), 6);
    expect(marcumQ1(5, 1)).toBeGreaterThan(0.999);
  });
  it('Gauss–Legendre integrates polynomials exactly', () => {
    const { x, w } = gaussLegendre(5);
    let s = 0;
    for (let i = 0; i < 5; i++) s += w[i]! * x[i]! ** 8;
    expect(s).toBeCloseTo(2 / 9, 12);
    expect(integrate(Math.sin, 0, Math.PI)).toBeCloseTo(2, 12);
  });
  it('Chebyshev polynomials outside [-1, 1]', () => {
    expect(chebT(3, 2)).toBeCloseTo(4 * 8 - 3 * 2, 9);
    expect(chebT(3, -2)).toBeCloseTo(-26, 9);
  });
  it('ITU-R P.526 knife edge', () => {
    expect(knifeEdgeLoss(0)).toBeCloseTo(6.03, 1);
    expect(knifeEdgeLoss(-1)).toBe(0);
  });
});

describe('optimisers', () => {
  it('Brent finds roots', () => expect(brent((x) => x * x * x - 2, 0, 2)).toBeCloseTo(Math.cbrt(2), 10));
  it('golden section', () => expect(goldenMin((x) => (x - 1.3) ** 2, 0, 3).x).toBeCloseTo(1.3, 6));
  it('Nelder–Mead on Rosenbrock', () => {
    const r = nelderMead((p) => 100 * (p[1]! - p[0]! ** 2) ** 2 + (1 - p[0]!) ** 2, [-1, 1], [0.5, 0.5], 4000, 1e-16);
    expect(r.x[0]).toBeCloseTo(1, 3);
  });
  it('differential evolution on a shifted sphere is reproducible', () => {
    const f = (x: number[]) => x.reduce((s, v, i) => s + (v - i) ** 2, 0);
    const o = { lower: [-5, -5, -5], upper: [5, 5, 5], generations: 120, seed: 7 };
    const a = differentialEvolution(f, o);
    const b = differentialEvolution(f, o);
    expect(a.f).toBeLessThan(1e-6);
    expect(a.x).toEqual(b.x);
  });
});

describe('linear algebra and complex numbers', () => {
  it('complex LU solves a random system', () => {
    const rng = new Rng(3);
    const n = 30;
    const A = cmatrix(n);
    for (let i = 0; i < n * n; i++) {
      A.re[i] = rng.normal();
      A.im[i] = rng.normal();
    }
    const x = cvector(n);
    for (let i = 0; i < n; i++) {
      x.re[i] = rng.normal();
      x.im[i] = rng.normal();
    }
    const b = matVec(A, x);
    const copy = { n, re: Float64Array.from(A.re), im: Float64Array.from(A.im) };
    const sol = luSolve(luDecompose(copy), b);
    for (let i = 0; i < n; i++) {
      expect(sol.re[i]).toBeCloseTo(x.re[i]!, 9);
      expect(sol.im[i]).toBeCloseTo(x.im[i]!, 9);
    }
  });
  it('singular matrices are rejected', () => expect(() => luDecompose(cmatrix(3))).toThrow(/singular/));
  it('real solver', () => expect(solveReal([[2, 1], [1, 3]], [3, 5])).toEqual([0.8, 1.4].map((v) => expect.closeTo(v, 12))));
  it('complex helpers', () => {
    const z = div(mul(c(1, 2), c(3, -1)), c(3, -1));
    expect(z.re).toBeCloseTo(1, 12);
    expect(z.im).toBeCloseTo(2, 12);
    const s = sqrt(c(-4, 0));
    expect(s.im).toBeCloseTo(2, 12);
    expect(tanh(c(100, 1)).re).toBe(1);
    expect(vswr(gamma(c(100, 0), 50))).toBeCloseTo(2, 12);
  });
  it('Wilson interval contains the truth', () => {
    const w = wilson(50, 100);
    expect(w.lo).toBeLessThan(0.5);
    expect(w.hi).toBeGreaterThan(0.5);
  });
});
