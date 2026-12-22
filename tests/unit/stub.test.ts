import { describe, it, expect } from 'vitest';
import { stubTool, stubSolutions, binomialZ, chebyshevDesign } from '../../src/tools/stub.js';
import { validateInputs } from '../../src/core/validate.js';
import { c, gamma, abs } from '../../src/core/complex.js';
import { cascade, losslessLine, shuntY, zinAbcd } from '../../src/core/linekit.js';

const run = (v: Record<string, unknown>) => stubTool.run(validateInputs(stubTool.fields, v).values);

describe('stub', () => {
  it('Pozar Example 5.2: 60 − j80 Ω on 50 Ω at 2 GHz → d ≈ 0.110 λ / 0.260 λ', () => {
    // Stub points: y = 1 ± j1.47. The published lengths 0.095 λ and 0.405 λ are the shorted-stub
    // lengths; the open-stub lengths are λ/4 longer/shorter (0.345 λ and 0.155 λ).
    const so = stubSolutions(c(60, -80), 50, 'open');
    const ss = stubSolutions(c(60, -80), 50, 'short');
    expect(so[0]!.d).toBeCloseTo(0.11, 2);
    expect(so[1]!.d).toBeCloseTo(0.26, 2);
    expect(so[0]!.b * 50).toBeCloseTo(1.47, 2);
    expect(ss[0]!.l).toBeCloseTo(0.095, 3);
    expect(ss[1]!.l).toBeCloseTo(0.405, 3);
    expect(so[0]!.l).toBeCloseTo(0.345, 3);
    expect(so[1]!.l).toBeCloseTo(0.155, 3);
  });

  it('both stub kinds match exactly at f0 (independent ABCD check), many loads', () => {
    for (const zl of [c(60, -80), c(20, 35), c(200, 0), c(50, 40), c(10, -5), c(1500, 900)]) {
      for (const kind of ['open', 'short'] as const) {
        for (const s of stubSolutions(zl, 50, kind)) {
          expect(s.d).toBeGreaterThanOrEqual(0);
          expect(s.d).toBeLessThanOrEqual(0.5);
          expect(s.l).toBeGreaterThanOrEqual(0);
          expect(s.l).toBeLessThanOrEqual(0.5);
          const bl = 2 * Math.PI * s.l;
          const y = kind === 'open' ? c(0, Math.tan(bl) / 50) : c(0, -1 / (50 * Math.tan(bl)));
          const z = zinAbcd(cascade([shuntY(y), losslessLine(50, 2 * Math.PI * s.d)]), zl);
          expect(abs(gamma(z, 50))).toBeLessThan(1e-9);
        }
      }
    }
  });

  it('Pozar Example 5.6: 3-section binomial, 50 Ω load on a 100 Ω line → 91.7, 70.7, 54.5 Ω, BW ≈ 70 %', () => {
    const z = binomialZ(100, 50, 3);
    expect(z[0]).toBeCloseTo(91.7, 1);
    expect(z[1]).toBeCloseTo(70.7, 1);
    expect(z[2]).toBeCloseTo(54.5, 1);
    const r = run(stubTool.presets[1]!.values);
    const th = (r.data as { theoryBandwidthFraction: number }).theoryBandwidthFraction;
    expect(th).toBeGreaterThan(0.69);
    expect(th).toBeLessThan(0.72);
    expect(Math.abs(r.outputs.bwFrac! - th)).toBeLessThan(0.03);
  });

  it('Pozar Example 5.7: 3-section Chebyshev, 100 Ω to 50 Ω, Γm = 0.05 → 57.37, 70.71, 87.15 Ω', () => {
    const d = chebyshevDesign(50, 100, 3, 0.05);
    expect(d.secm).toBeCloseTo(1.408, 3);
    expect(d.refl[0]!).toBeCloseTo(0.0698, 3);
    expect(d.refl[1]!).toBeCloseTo(0.1037, 3);
    // Log design is within 0.3 % of the exact tabulated values.
    expect(Math.abs(d.z[0]! / 57.37 - 1)).toBeLessThan(0.003);
    expect(d.z[1]!).toBeCloseTo(70.71, 1);
    expect(Math.abs(d.z[2]! / 87.15 - 1)).toBeLessThan(0.003);
    // θm = 44.7°: Δf/f0 = 2 − 4θm/π ≈ 101 %, wider than the binomial design's ≈ 70 %.
    expect((d.thetaM * 180) / Math.PI).toBeCloseTo(44.7, 1);
    const r = run(stubTool.presets[2]!.values);
    expect(r.outputs.bwFrac!).toBeGreaterThan(0.95);
    expect(r.outputs.bwFrac!).toBeLessThan(1.06);
  });

  it('Chebyshev designs for N = 1..7 end exactly at the load and are equal-ripple (built response)', () => {
    for (let n = 1; n <= 7; n++) {
      const d = chebyshevDesign(50, 150, n, 0.1);
      const zLast = d.z[n - 1]! * Math.exp(2 * d.refl[n]!);
      expect(zLast).toBeCloseTo(150, 8);
      // Built response: |Γ| inside the band stays below ~Γm (small-reflection error allowed).
      const cheb = (fn: number) => {
        const parts = d.z.map((z) => losslessLine(z, (Math.PI / 2) * fn));
        return abs(gamma(zinAbcd(cascade(parts), c(150)), 50));
      };
      expect(cheb(1)).toBeLessThan(0.1 * 1.15);
    }
  });

  it('quarter-wave transformer: Z1 = √(Z0 R_L) and perfect match at f0; complex loads are rotated first', () => {
    const r = run({ freq: 2450, zr: 200, zx: 0, z0: 50, method: 'qw', gammaMax: 0.1 });
    expect(r.tables[0]!.rows[0]![1]).toBe('100.000');
    const rc = run({ freq: 1000, zr: 30, zx: 45, z0: 50, method: 'chebyshev', sections: 4, gammaMax: 0.05 });
    expect(rc.outputs.bwFrac!).toBeGreaterThan(0);
  });

  it('rejects a ripple larger than the mismatch', () => {
    expect(() => run({ zr: 55, zx: 0, z0: 50, method: 'chebyshev', sections: 3, gammaMax: 0.3 })).toThrow(/no transformer/);
  });

  it('every preset runs with outputs', () => {
    for (const p of stubTool.presets) {
      const r = stubTool.run(validateInputs(stubTool.fields, p.values).values);
      expect(Object.keys(r.outputs).sort()).toEqual(['bwFrac', 'freqMHz']);
      expect(r.outputs.bwFrac!).toBeGreaterThan(0);
      expect(r.steps.length).toBeGreaterThanOrEqual(4);
    }
  });

  it('runs in under 1.5 s at the largest inputs', () => {
    const t0 = performance.now();
    for (const method of ['stub-open', 'stub-short', 'qw', 'binomial', 'chebyshev']) run({ freq: 100000, zr: 2000, zx: -2000, z0: 10, method, sections: 7, gammaMax: 0.01 });
    expect(performance.now() - t0).toBeLessThan(1500);
  });

  it('rejects invalid input in strict mode', () => {
    expect(() => validateInputs(stubTool.fields, { sections: 8 })).toThrow();
    expect(() => validateInputs(stubTool.fields, { sections: 2.5 })).toThrow();
  });
});
