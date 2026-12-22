import { describe, it, expect } from 'vitest';
import { arrayTool, chebyshevWeights, directivity, directivityIsoExact, measure, taperWeights } from '../../src/tools/array.js';
import { validateInputs } from '../../src/core/validate.js';

const run = (v: Record<string, unknown>) => arrayTool.run(validateInputs(arrayTool.fields, v).values);

/** Brute force: expand T_{N−1}(x0 cos(ψ/2)) into exponentials e^{j(n−c)ψ} with binomials. */
function bruteCheb(N: number, sllDb: number): number[] {
  const R = 10 ** (sllDb / 20);
  const x0 = Math.cosh(Math.acosh(R) / (N - 1));
  // Power-basis coefficients of T_m by T_{m+1} = 2z T_m − T_{m−1}.
  let a = [1];
  let b = [0, 1];
  for (let m = 1; m < N - 1; m++) {
    const nx = new Array<number>(b.length + 1).fill(0);
    b.forEach((v, i) => (nx[i + 1]! += 2 * v));
    a.forEach((v, i) => (nx[i]! -= v));
    a = b;
    b = nx;
  }
  const T = N - 1 === 0 ? [1] : b;
  const binom = (n: number, k: number) => {
    let r = 1;
    for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
    return r;
  };
  const w = new Array<number>(N).fill(0);
  const c = (N - 1) / 2;
  T.forEach((coef, k) => {
    if (!coef) return;
    for (let j = 0; j <= k; j++) {
      const e = (k - 2 * j) / 2; // exponent of e^{jψ}
      const n = e + c;
      w[n]! += (coef * x0 ** k * binom(k, j)) / 2 ** k;
    }
  });
  const mx = Math.max(...w);
  return w.map((v) => v / mx);
}

describe('array synthesis', () => {
  it('Chebyshev N=5, 20 dB matches the published ratios 1 : 1.6085 : 1.9319 and a brute-force expansion', () => {
    const { w, x0 } = chebyshevWeights(5, 20);
    expect(x0).toBeCloseTo(1.2933, 4);
    const edge = w[0]!;
    expect(w[1]! / edge).toBeCloseTo(1.6085, 3);
    expect(w[2]! / edge).toBeCloseTo(1.9319, 3);
    for (const [N, s] of [[5, 20], [8, 30], [10, 26], [13, 40]] as const) {
      const ref = bruteCheb(N, s);
      chebyshevWeights(N, s).w.forEach((v, i) => expect(v).toBeCloseTo(ref[i]!, 9));
    }
  });

  it('uniform N=8, d=λ/2: first sidelobe equals the exact discrete value (−12.80 dB); N=64 approaches −13.26 dB', () => {
    const exact = (N: number) => {
      let best = 0;
      for (let i = 1; i < 200000; i++) {
        const psi = (2 * Math.PI) / N + ((2 * Math.PI) / N) * (i / 200000);
        best = Math.max(best, Math.abs(Math.sin((N * psi) / 2) / (N * Math.sin(psi / 2))));
      }
      return 20 * Math.log10(best);
    };
    const m8 = measure(taperWeights(8, 'uniform', 30), 0.5, 0, 'iso');
    expect(Math.abs(m8.sllDb - exact(8))).toBeLessThan(0.02);
    expect(m8.sllDb).toBeCloseTo(-12.8, 1);
    const m64 = measure(taperWeights(64, 'uniform', 30), 0.5, 0, 'iso');
    expect(Math.abs(m64.sllDb - -13.26)).toBeLessThan(0.03);
    // Half-power beamwidth of a uniform broadside array ≈ 0.886 λ/(N d) rad for large N.
    expect(m64.hpbwDeg).toBeCloseTo((0.886 / 32) * (180 / Math.PI), 1);
  });

  it('Chebyshev N=8, 30 dB: every sidelobe within 0.2 dB of −30 dB (equal ripple)', () => {
    const m = measure(chebyshevWeights(8, 30).w, 0.5, 0, 'iso');
    expect(m.sidelobesDb.length).toBeGreaterThanOrEqual(4);
    for (const s of m.sidelobesDb) expect(Math.abs(s + 30)).toBeLessThan(0.2);
    expect(Math.max(...m.sidelobesDb) - Math.min(...m.sidelobesDb)).toBeLessThan(0.2);
  });

  it('points the beam at the steering angle', () => {
    for (const [taper, steer] of [['chebyshev', 20], ['uniform', -45], ['cosine', 60]] as const) {
      const r = run({ n: 16, d: 0.5, steer, taper, sll: 30, element: 'iso' });
      expect(Math.abs(r.outputs.peakDeg! - steer)).toBeLessThan(0.05);
    }
  });

  it('warns about a grating lobe at d = 1 λ steered 30°, and not at d = 0.5 λ', () => {
    const r = run({ n: 8, d: 1, steer: 30, taper: 'uniform', element: 'iso' });
    expect(r.warnings.some((w) => /grating lobe/i.test(w))).toBe(true);
    expect((r.data.measure as { gratingU: number[] }).gratingU[0]).toBeCloseTo(-0.5, 9);
    expect(r.outputs.peakDeg!).toBeCloseTo(30, 1);
    const ok = run({ n: 8, d: 0.5, steer: 30, taper: 'uniform', element: 'iso' });
    expect(ok.warnings.some((w) => /grating lobe/i.test(w))).toBe(false);
  });

  it('numerical directivity agrees with the closed form for isotropic elements', () => {
    const cases: [number, number, number, 'uniform' | 'chebyshev' | 'cosine'][] = [
      [8, 0.5, 0, 'uniform'],
      [16, 0.7, 25, 'chebyshev'],
      [5, 0.3, -60, 'cosine'],
      [64, 2, 10, 'uniform'],
    ];
    for (const [N, d, s, t] of cases) {
      const w = taperWeights(N, t, 30);
      const u0 = Math.sin((s * Math.PI) / 180);
      const fmax = w.reduce((a, b) => a + b, 0);
      const num = directivity(w, d, u0, 'iso', fmax).d;
      expect(Math.abs(num / directivityIsoExact(w, d, u0) - 1)).toBeLessThan(1e-4);
    }
    // Uniform broadside, λ/2 spacing: D = N exactly.
    expect(directivityIsoExact(Array(8).fill(1), 0.5, 0)).toBeCloseTo(8, 9);
  });

  it('a single-dipole-like check: dipole element raises broadside directivity above the isotropic array', () => {
    const a = run({ n: 4, d: 0.75, steer: 0, taper: 'uniform', element: 'iso' });
    const b = run({ n: 4, d: 0.75, steer: 0, taper: 'uniform', element: 'dipole' });
    expect(b.outputs.directivityDbi!).toBeGreaterThan(a.outputs.directivityDbi!);
  });
});

describe('array tool', () => {
  it('runs every preset', () => {
    for (const p of arrayTool.presets) {
      const { values } = validateInputs(arrayTool.fields, p.values);
      const r = arrayTool.run(values);
      expect(r.charts.length).toBe(4);
      expect(Number.isFinite(r.outputs.directivityDbi!)).toBe(true);
    }
  });

  it('finishes in under 1.5 s at the largest inputs', () => {
    const t = performance.now();
    run({ n: 64, d: 2, steer: 80, taper: 'chebyshev', sll: 60, element: 'dipole' });
    run({ n: 64, d: 2, steer: -80, taper: 'uniform', sll: 13, element: 'iso' });
    expect((performance.now() - t) / 2).toBeLessThan(1500);
  });

  it('rejects out-of-range inputs', () => {
    expect(() => validateInputs(arrayTool.fields, { n: 65 })).toThrow();
    expect(() => validateInputs(arrayTool.fields, { taper: 'taylor' })).toThrow();
  });
});
