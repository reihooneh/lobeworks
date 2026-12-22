import { describe, it, expect } from 'vitest';
import { multipathTool, reflection, complexPermittivity, twoRay, planeEarthDb, findNulls, nullPhase, GROUNDS } from '../../src/tools/multipath.js';
import { abs, c } from '../../src/core/complex.js';
import { validateInputs } from '../../src/core/validate.js';

const C0 = 299792458;
const perfect = () => c(-1, 0);

describe('multipath core', () => {
  it('perfect reflector far beyond the breakpoint gives the plane-earth law', () => {
    const lam = C0 / 900e6;
    const h1 = 30;
    const h2 = 2;
    const db = (4 * h1 * h2) / lam;
    for (const f of [30, 100, 300]) {
      const d = f * db;
      expect(twoRay(d, h1, h2, lam, perfect).loss).toBeCloseTo(planeEarthDb(d, h1, h2), 1);
    }
    // slope 40 dB/decade
    const a = twoRay(100 * db, h1, h2, lam, perfect).loss;
    const b = twoRay(1000 * db, h1, h2, lam, perfect).loss;
    expect(b - a).toBeCloseTo(40, 1);
  });

  it('real ground, horizontal, tends to plane earth far out (Γ → −1)', () => {
    const lam = C0 / 145e6;
    const eps = complexPermittivity(15, 1e-3, lam);
    const d = 200 * (4 * 10 * 2) / lam;
    const t = twoRay(d, 10, 2, lam, (p) => reflection(p, eps, 'horizontal'));
    expect(Math.abs(t.loss - planeEarthDb(d, 10, 2))).toBeLessThan(0.5);
  });

  it('grazing incidence gives Γ → −1 for both polarisations', () => {
    for (const g of Object.values(GROUNDS)) {
      const eps = complexPermittivity(g.er, g.sigma, 1);
      for (const pol of ['vertical', 'horizontal'] as const) {
        const G = reflection(1e-7, eps, pol);
        expect(G.re).toBeCloseTo(-1, 4);
        expect(G.im).toBeCloseTo(0, 4);
      }
    }
  });

  it('Brewster angle for lossless ground at atan(1/√εr) with |Γv| = 0', () => {
    for (const er of [3, 15, 70]) {
      const eps = c(er, 0);
      const psiB = Math.atan(1 / Math.sqrt(er));
      expect(abs(reflection(psiB, eps, 'vertical'))).toBeLessThan(1e-12);
      // and it is the minimum on a fine grid
      let best = 0;
      let bestV = Infinity;
      for (let i = 1; i < 90000; i++) {
        const p = (i / 90000) * (Math.PI / 2);
        const v = abs(reflection(p, eps, 'vertical'));
        if (v < bestV) {
          bestV = v;
          best = p;
        }
      }
      expect(best).toBeCloseTo(psiB, 4);
    }
  });

  it('normal incidence gives (1 − √εr)/(1 + √εr) for horizontal polarisation', () => {
    const G = reflection(Math.PI / 2, c(9, 0), 'horizontal');
    expect(G.re).toBeCloseTo(-0.5, 12);
  });

  it('nulls of a perfect reflector sit where Δ = mλ', () => {
    const lam = C0 / 450e6;
    const h1 = 20;
    const h2 = 3;
    const { nulls, total } = findNulls(10, 5000, h1, h2, lam, perfect);
    expect(total).toBeGreaterThan(3);
    for (const n of nulls) {
      // exact geometry: 4h1h2/(r1+r2) = mλ
      const r1 = Math.hypot(n.predicted, h1 - h2);
      const r2 = Math.hypot(n.predicted, h1 + h2);
      expect((4 * h1 * h2) / (r1 + r2)).toBeCloseTo(n.m * lam, 9);
      expect(Math.abs(n.found / n.predicted - 1)).toBeLessThan(2e-3);
      // at a null the two rays subtract: |S| = 1 − r1/r2
      const ratio = Math.hypot(n.found, h1 - h2) / Math.hypot(n.found, h1 + h2);
      expect(n.depthDb).toBeCloseTo(-20 * Math.log10(1 - ratio), 1);
    }
    // farthest null is m = 1 at about 2h1h2/λ
    expect(nulls[0]!.m).toBe(1);
    expect(nulls[0]!.predicted / ((2 * h1 * h2) / lam)).toBeCloseTo(1, 1);
  });

  it('nulls on real ground match the phase prediction', () => {
    for (const [pol, f, h1, h2] of [['horizontal', 450, 15, 3], ['vertical', 900, 30, 10]] as const) {
      const lam = C0 / (f * 1e6);
      const eps = complexPermittivity(15, 1e-3, lam);
      const gfn = (p: number) => reflection(p, eps, pol);
      const { nulls } = findNulls(10, 30000, h1, h2, lam, gfn);
      const deep = nulls.filter((n) => n.depthDb > 10);
      expect(deep.length).toBeGreaterThan(1);
      for (const n of nulls) expect(nullPhase(n.predicted, h1, h2, lam, gfn)).toBeCloseTo(2 * Math.PI * n.m, 6);
      for (const n of deep) expect(Math.abs(n.found / n.predicted - 1)).toBeLessThan(0.01);
    }
  });
});

describe('multipath tool', () => {
  it('runs every preset', () => {
    expect(multipathTool.presets.length).toBeGreaterThanOrEqual(3);
    for (const p of multipathTool.presets) {
      const { values } = validateInputs(multipathTool.fields, p.values);
      const r = multipathTool.run(values);
      expect(r.charts.length).toBe(4);
      for (const k of ['excessDb', 'breakpointKm', 'freqMHz']) expect(Number.isFinite(r.outputs[k])).toBe(true);
      const ch = multipathTool.chains![0]!.map(r.outputs);
      expect(ch.extra).toBeGreaterThanOrEqual(-6.03);
    }
  });

  it('refuses dmin ≥ dmax', () => {
    const { values } = validateInputs(multipathTool.fields, { ...multipathTool.presets[0]!.values, dmin: 5, dmax: 1 });
    expect(() => multipathTool.run(values)).toThrow(/greater than/);
  });

  it('finishes quickly at the largest inputs', () => {
    const t0 = performance.now();
    multipathTool.run(validateInputs(multipathTool.fields, { freq: 30000, h1: 1000, h2: 1000, dmin: 0.001, dmax: 200, ground: 'sea', pol: 'vertical' }).values);
    expect(performance.now() - t0).toBeLessThan(1500);
  });

  it('rejects invalid input', () => {
    expect(() => validateInputs(multipathTool.fields, { ground: 'swamp' })).toThrow();
    expect(() => validateInputs(multipathTool.fields, { h1: 0 })).toThrow();
  });
});
