import { describe, it, expect } from 'vitest';
import { tlineTool, solveLine, cableById, totalLossDb, matchedDbPerM, CABLES, cableFit } from '../../src/tools/tline.js';
import { validateInputs } from '../../src/core/validate.js';
import { c } from '../../src/core/complex.js';

const run = (v: Record<string, unknown>) => tlineTool.run(validateInputs(tlineTool.fields, v).values);
const lam = (fMHz: number) => 299792458 / (fMHz * 1e6);

describe('tline', () => {
  it('lossless λ/4 line inverts the load: Z_in = Z0²/Z_L', () => {
    for (const zl of [c(100, 0), c(25, 40), c(10, -70)]) {
      const s = solveLine(cableById('ideal'), 100, zl, lam(100) / 4);
      const d = zl.re * zl.re + zl.im * zl.im;
      expect(s.zin.re).toBeCloseTo((2500 * zl.re) / d, 6);
      expect(s.zin.im).toBeCloseTo((-2500 * zl.im) / d, 6);
    }
  });

  it('lossless λ/2 line repeats the load', () => {
    const s = solveLine(cableById('ideal'), 50, c(73, 42.5), lam(50) / 2);
    expect(s.zin.re).toBeCloseTo(73, 6);
    expect(s.zin.im).toBeCloseTo(42.5, 6);
  });

  it('closed-form λ/8 case: 100 Ω on a 50 Ω line gives 40 − j30 Ω', () => {
    const s = solveLine(cableById('ideal'), 144, c(100, 0), lam(144) / 8);
    expect(s.zin.re).toBeCloseTo(40, 6);
    expect(s.zin.im).toBeCloseTo(-30, 6);
  });

  it('matched lossy line: Z_in = Z0, SWR 1 and loss = α·l', () => {
    for (const id of ['rg58', 'lmr400', 'rg6']) {
      const cb = cableById(id);
      const s = solveLine(cb, 435, c(cb.z0, 0), 37);
      expect(s.zin.re).toBeCloseTo(cb.z0, 9);
      expect(s.totalDb).toBeCloseTo(matchedDbPerM(cb, 435) * 37, 9);
      expect(s.totalDb).toBeCloseTo(s.alpha * 37 * (20 / Math.LN10), 9);
    }
  });

  it('cable fit passes through both datasheet points', () => {
    for (const cb of CABLES) {
      const { k1, k2 } = cableFit(cb);
      expect(k1).toBeGreaterThanOrEqual(0);
      expect(k2).toBeGreaterThanOrEqual(0);
      for (const [f, a] of cb.pts) expect(matchedDbPerM(cb, f) * 100).toBeCloseTo(a, 6);
    }
  });

  it('total-loss formula: ARRL example 1 dB matched, SWR 3 → 1.50 dB; equals a direct power balance', () => {
    expect(totalLossDb(1, 0.5)).toBeCloseTo(1.504, 3);
    // Direct: P_in = ½ Re(V I*) at the input from Z_in, P_L from the load, using V(d), I(d).
    const cb = cableById('rg58');
    const zl = c(150, -60);
    const s = solveLine(cb, 30, zl, 25);
    const a = s.alpha * 25;
    const g2 = s.gl.re ** 2 + s.gl.im ** 2;
    const direct = 10 * Math.log10((Math.exp(2 * a) - g2 * Math.exp(-2 * a)) / (1 - g2));
    expect(s.totalDb).toBeCloseTo(direct, 9);
  });

  it('Pozar-style: |Γ_in| = |Γ_L| e^{−2αl} for a lossy line', () => {
    const s = solveLine(cableById('rg213'), 14.2, c(20, 35), 41);
    const gi = Math.hypot(s.gin.re, s.gin.im);
    const gl = Math.hypot(s.gl.re, s.gl.im);
    expect(gi).toBeCloseTo(gl * Math.exp(-2 * s.alpha * 41), 10);
  });

  it('tanh stays stable for very long lossy lines (Z_in → Z0, no NaN)', () => {
    const s = solveLine(cableById('rg58'), 3000, c(5000, 5000), 500);
    expect(Number.isFinite(s.zin.re) && Number.isFinite(s.zin.im)).toBe(true);
    expect(s.zin.re).toBeCloseTo(50, 6);
    expect(Number.isFinite(s.totalDb)).toBe(true);
    const r = run({ freq: 3000, zr: 0.1, zx: 5000, cable: 'rg58', len: 500, power: 10000 });
    for (const v of Object.values(r.outputs)) expect(Number.isFinite(v)).toBe(true);
  });

  it('every preset runs and gives finite outputs and the agreed keys', () => {
    for (const p of tlineTool.presets) {
      const r = tlineTool.run(validateInputs(tlineTool.fields, p.values).values);
      expect(Object.keys(r.outputs).sort()).toEqual(['freqMHz', 'lossDb', 'swrIn', 'swrLoad', 'zinIm', 'zinRe']);
      for (const v of Object.values(r.outputs)) expect(Number.isFinite(v)).toBe(true);
      expect(r.steps.length).toBeGreaterThanOrEqual(4);
      const chain = tlineTool.chains![0]!.map(r.outputs);
      expect(Object.keys(chain).sort()).toEqual(['freq', 'zr', 'zx']);
    }
    // the quarter-wave preset really inverts 100 Ω to 25 Ω
    const qw = run(tlineTool.presets[4]!.values);
    expect(qw.outputs.zinRe!).toBeCloseTo(25, 4);
  });

  it('runs in well under 1.5 s at the largest inputs', () => {
    const t0 = performance.now();
    for (const cable of ['ideal', 'ladder450', 'rg58']) run({ freq: 3000, zr: 5000, zx: -5000, cable, len: 500, power: 10000 });
    run({ freq: 0.1, zr: 0.1, zx: 0, cable: 'ideal', len: 500, power: 0.001 });
    expect(performance.now() - t0).toBeLessThan(1500);
  });

  it('rejects out-of-range input in strict mode', () => {
    expect(() => validateInputs(tlineTool.fields, { freq: 0, cable: 'rg58' })).toThrow();
    expect(() => validateInputs(tlineTool.fields, { cable: 'rg999' })).toThrow();
  });
});
