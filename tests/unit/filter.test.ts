import { describe, it, expect } from 'vitest';
import { filterTool, butterworthG, chebyshevG, designLadder, scaleElement, ladderResponse, monteCarlo, prototypeG } from '../../src/tools/filter.js';
import { validateInputs } from '../../src/core/validate.js';

const run = (v: Record<string, unknown>) => filterTool.run(validateInputs(filterTool.fields, v).values);

describe('filter prototypes (Pozar Tables 8.3 / 8.4)', () => {
  it('Butterworth g-values', () => {
    const g3 = butterworthG(3);
    [1, 1, 2, 1, 1].forEach((v, i) => expect(g3[i]!).toBeCloseTo(v, 10));
    const g5 = butterworthG(5);
    [0.618, 1.618, 2.0, 1.618, 0.618].forEach((v, i) => expect(g5[i + 1]!).toBeCloseTo(v, 3));
  });
  it('Chebyshev 0.5 dB, N = 3', () => {
    const g = chebyshevG(3, 0.5);
    [1.5963, 1.0967, 1.5963, 1.0].forEach((v, i) => expect(g[i + 1]!).toBeCloseTo(v, 4));
  });
  it('Chebyshev 3 dB, N = 5 and 0.5 dB, N = 4 (even load)', () => {
    const g = chebyshevG(5, 3);
    [3.4817, 0.7618, 4.5381, 0.7618, 3.4817, 1.0].forEach((v, i) => expect(g[i + 1]!).toBeCloseTo(v, 2)); // table rounded
    const g4 = chebyshevG(4, 0.5);
    [1.6703, 1.1926, 2.3661, 0.8419, 1.9841].forEach((v, i) => expect(g4[i + 1]!).toBeCloseTo(v, 3));
  });
});

describe('filter scaling', () => {
  it('Pozar Example 8.3: 2 GHz, 50 Ω, N = 5 maximally flat LPF', () => {
    const p = designLadder('lp', butterworthG(5), 2e9, 50);
    expect(p[0]!.C * 1e12).toBeCloseTo(0.984, 2);
    expect(p[1]!.L * 1e9).toBeCloseTo(6.438, 2);
    expect(p[2]!.C * 1e12).toBeCloseTo(3.183, 2);
    expect(p[3]!.L * 1e9).toBeCloseTo(6.438, 2);
    expect(p[4]!.C * 1e12).toBeCloseTo(0.984, 2);
  });
  it('Pozar Example 8.4: band-pass element transformations (1 GHz, 10 %)', () => {
    // series resonator from g1 = 1.5963: L = 127.0 nH, C = 0.199 pF
    const s = scaleElement('bp', 1.5963, false, 1e9, 50, 0.1);
    expect(s.L * 1e9).toBeCloseTo(127.0, 0);
    expect(s.C * 1e12).toBeCloseTo(0.199, 3);
    // shunt tank from g2 = 1.0967: L = 0.726 nH, C = 34.91 pF
    const t = scaleElement('bp', 1.0967, true, 1e9, 50, 0.1);
    expect(t.L * 1e9).toBeCloseTo(0.726, 3);
    expect(t.C * 1e12).toBeCloseTo(34.91, 1);
  });
});

describe('filter response', () => {
  it('Butterworth is −3.01 dB at fc (LP, HP) and at the BP band edges', () => {
    const lp = designLadder('lp', butterworthG(5), 10e6, 50);
    expect(ladderResponse(lp, 10e6, 50, 50).s21).toBeCloseTo(-3.0103, 3);
    const hp = designLadder('hp', butterworthG(4), 10e6, 50);
    expect(ladderResponse(hp, 10e6, 50, 50).s21).toBeCloseTo(-3.0103, 3);
    const d = 0.1;
    const bp = designLadder('bp', butterworthG(3), 100e6, 50, d);
    const f2 = 100e6 * (Math.sqrt(1 + (d / 2) ** 2) + d / 2);
    expect(ladderResponse(bp, f2, 50, 50).s21).toBeCloseTo(-3.0103, 3);
    expect(ladderResponse(bp, 100e6, 50, 50).s21).toBeCloseTo(0, 6);
  });
  it('Chebyshev passband ripple equals the spec (odd and even order)', () => {
    for (const [n, rip] of [[5, 0.5], [4, 1], [7, 0.1]] as const) {
      const g = chebyshevG(n, rip);
      const lp = designLadder('lp', g, 1e6, 50);
      let worst = 0;
      for (let i = 0; i <= 2000; i++) worst = Math.min(worst, ladderResponse(lp, (i / 2000) * 1e6 + 1, 50, 50 / g[n + 1]!).s21);
      expect(-worst).toBeCloseTo(rip, 3);
      expect(ladderResponse(lp, 1e6, 50, 50 / g[n + 1]!).s21).toBeCloseTo(-rip, 6);
    }
  });
  it('a lossless ladder conserves power: |S21|² + |S11|² = 1', () => {
    const p = designLadder('bp', prototypeG('chebyshev', 5, 0.2), 50e6, 50, 0.2);
    for (const f of [30e6, 47e6, 50e6, 60e6]) {
      const r = ladderResponse(p, f, 50, 50);
      expect(10 ** (r.s21 / 10) + 10 ** (r.s11 / 10)).toBeCloseTo(1, 9);
    }
  });
  it('Monte Carlo is reproducible by seed and differs between seeds', () => {
    const p = designLadder('lp', butterworthG(5), 10e6, 50);
    const f = [1e6, 5e6, 10e6, 20e6];
    const a = monteCarlo(p, f, [0, 1], 20e6, 50, 50, 100, 5, 200, 42, 20, 1);
    const b = monteCarlo(p, f, [0, 1], 20e6, 50, 50, 100, 5, 200, 42, 20, 1);
    const c = monteCarlo(p, f, [0, 1], 20e6, 50, 50, 100, 5, 200, 43, 20, 1);
    expect(a).toEqual(b);
    expect(a.stopAtt).not.toEqual(c.stopAtt);
    for (let i = 0; i < f.length; i++) expect(a.p5[i]!).toBeLessThanOrEqual(a.p95[i]!);
    const zero = monteCarlo(p, f, [0, 1], 20e6, 50, 50, 100, 0, 20, 1, 0, 10);
    expect(zero.p5).toEqual(zero.p95);
  });
});

describe('filter tool', () => {
  it('runs every preset', () => {
    for (const p of filterTool.presets) {
      const r = run(p.values);
      expect(r.charts.length).toBeGreaterThanOrEqual(3);
      expect(Number.isFinite(r.outputs.ilDb!)).toBe(true);
      expect(Number.isFinite(r.outputs.stopDb!)).toBe(true);
      expect(r.steps.length).toBeGreaterThanOrEqual(4);
    }
  });
  it('Pozar Example 8.3 preset meets 15 dB at 3 GHz with N = 5', () => {
    const r = run(filterTool.presets[1]!.values);
    expect(r.metrics.find((m) => m.label.startsWith('Order'))!.value).toBe('5 / 5');
    expect(r.outputs.stopDb!).toBeGreaterThan(15);
  });
  it('chains to cascade with the filter as the first stage', () => {
    const r = run(filterTool.presets[0]!.values);
    const m = filterTool.chains![0]!.map(r.outputs);
    const stages = m.stages as number[][];
    expect(stages[0]![0]).toBeCloseTo(-r.outputs.ilDb!, 2);
    expect(stages.length).toBe(4);
  });
  it('throws when the reject frequency is in the passband', () => {
    expect(() => run({ type: 'lp', fc: 30, stopF: 20 })).toThrow(/passband/);
  });
  it('finishes in under 1.5 s at the largest inputs', () => {
    const t = performance.now();
    run({ type: 'bp', response: 'chebyshev', order: 9, ripple: 3, fc: 2000, bw: 2000, stopF: 10000, stopAtt: 120, tol: 20 });
    run({ type: 'lp', response: 'butterworth', order: 9, fc: 0.01, stopF: 10000, stopAtt: 120 });
    expect((performance.now() - t) / 2).toBeLessThan(1500);
  });
  it('rejects out-of-range inputs', () => {
    expect(() => validateInputs(filterTool.fields, { order: 10 }, 'strict')).toThrow();
    expect(() => validateInputs(filterTool.fields, { type: 'bs' }, 'strict')).toThrow();
  });
});
