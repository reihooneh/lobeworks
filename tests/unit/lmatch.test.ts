import { describe, it, expect } from 'vitest';
import { lmatchTool, lSolutions, lElements, piSolutions, tSolutions, toParts, networkZin, bandwidth10 } from '../../src/tools/lmatch.js';
import { validateInputs } from '../../src/core/validate.js';
import { c, gamma } from '../../src/core/complex.js';

const run = (v: Record<string, unknown>) => lmatchTool.run(validateInputs(lmatchTool.fields, v).values);

describe('lmatch', () => {
  it('Pozar Example 5.1: 200 − j100 Ω to 100 Ω at 500 MHz', () => {
    const zl = c(200, -100);
    const sols = lSolutions(zl, 100);
    expect(sols.length).toBe(2); // R_L > Z0: only the shunt-at-load topology
    const parts = sols.map((s) => toParts(lElements(s), 500e6));
    // Solution 1: shunt C = 0.92 pF, series L = 38.8 nH
    const s1 = parts.find((p) => p.some((q) => q.place === 'shunt' && q.kind === 'C'))!;
    expect(s1.find((q) => q.place === 'shunt')!.value * 1e12).toBeCloseTo(0.92, 2);
    expect(s1.find((q) => q.place === 'series')!.value * 1e9).toBeCloseTo(38.98, 1);
    // Solution 2: shunt L = 46.1 nH, series C = 2.61 pF
    const s2 = parts.find((p) => p.some((q) => q.place === 'shunt' && q.kind === 'L'))!;
    expect(s2.find((q) => q.place === 'shunt')!.value * 1e9).toBeCloseTo(46.1, 1);
    expect(s2.find((q) => q.place === 'series')!.value * 1e12).toBeCloseTo(2.6, 1);
    // jX = ±122.5 Ω, B = 2.90 mS / −6.90 mS
    const xs = sols.map((s) => s.x).sort((a, b) => a - b);
    expect(xs[0]).toBeCloseTo(-122.47, 2);
    expect(xs[1]).toBeCloseTo(122.47, 2);
    const bs = sols.map((s) => s.b * 1000).sort((a, b) => a - b);
    expect(bs[0]).toBeCloseTo(-6.899, 3);
    expect(bs[1]).toBeCloseTo(2.899, 3);
  });

  it('every exact solution (L, Pi, T) gives Z_in = z0 within 1e-6 at f0', () => {
    const loads = [c(200, -100), c(25, 15), c(8, -30), c(2200, -300), c(12, -450), c(50, 0.001), c(1, 300), c(4000, 4000)];
    const f0 = 100e6;
    for (const zl of loads) {
      for (const z0 of [50, 75, 300]) {
        const sets = [...lSolutions(zl, z0).map(lElements)];
        expect(sets.length).toBeGreaterThanOrEqual(2);
        for (const q of [12, 30]) {
          try {
            sets.push(...piSolutions(zl, z0, q));
          } catch {
            /* Q too low for this pair */
          }
          try {
            sets.push(...tSolutions(zl, z0, q));
          } catch {
            /* idem */
          }
        }
        for (const els of sets) {
          const z = networkZin(toParts(els, f0), zl, f0, f0);
          expect(Math.abs(z.re - z0)).toBeLessThan(1e-6 * z0);
          expect(Math.abs(z.im)).toBeLessThan(1e-6 * z0);
        }
      }
    }
  });

  it('Pi network: four solutions, all matched, and Q too low is rejected', () => {
    const zl = c(2200, -300);
    const pis = piSolutions(zl, 50, 10);
    expect(pis.length).toBe(4);
    for (const els of pis) {
      const g = gamma(networkZin(toParts(els, 7.1e6), zl, 7.1e6, 7.1e6), 50);
      expect(Math.hypot(g.re, g.im)).toBeLessThan(1e-8);
    }
    expect(() => piSolutions(zl, 50, 3)).toThrow(/too low/);
    expect(() => run({ zr: 2200, zx: -300, z0: 50, network: 'pi', q: 3 })).toThrow(/Q/);
  });

  it('higher loaded Q gives a narrower bandwidth', () => {
    const zl = c(2200, 0);
    const bw = (q: number) => Math.max(...piSolutions(zl, 50, q).map((e) => bandwidth10(toParts(e, 7e6), zl, 50, 7e6).bw));
    expect(bw(20)).toBeLessThan(bw(8));
  });

  it('every preset runs; outputs and ranking are consistent', () => {
    for (const p of lmatchTool.presets) {
      const r = lmatchTool.run(validateInputs(lmatchTool.fields, p.values).values);
      expect(Object.keys(r.outputs).sort()).toEqual(['bwMHz', 'freqMHz', 'rlDb']);
      for (const v of Object.values(r.outputs)) expect(Number.isFinite(v)).toBe(true);
      expect(r.outputs.bwMHz!).toBeGreaterThan(0);
      expect(r.steps.length).toBeGreaterThanOrEqual(4);
    }
  });

  it('runs in under 1.5 s at the largest inputs', () => {
    const t0 = performance.now();
    run({ freq: 6000, zr: 5000, zx: -5000, z0: 600, network: 'pi', q: 50 });
    run({ freq: 6000, zr: 0.5, zx: 5000, z0: 1, network: 't', q: 50 });
    run({ freq: 0.1, zr: 0.5, zx: -5000, z0: 600, network: 'l', q: 1 });
    expect(performance.now() - t0).toBeLessThan(1500);
  });

  it('rejects invalid input in strict mode', () => {
    expect(() => validateInputs(lmatchTool.fields, { q: 0 })).toThrow();
    expect(() => validateInputs(lmatchTool.fields, { network: 'x' })).toThrow();
  });
});
