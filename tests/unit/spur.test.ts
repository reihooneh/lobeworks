import { describe, it, expect } from 'vitest';
import { spurTool, findSpurs, solveLinear, rejectionDbc, type Side } from '../../src/tools/spur.js';
import { validateInputs } from '../../src/core/validate.js';

const run = (v: Record<string, unknown>) => spurTool.run(validateInputs(spurTool.fields, v).values);

/** Independent brute-force sweep: which (m, n) produce something in the IF band anywhere. */
function brute(rfLo: number, rfHi: number, ifF: number, ifBw: number, K: number, side: Side) {
  const sg = side === 'high' ? 1 : -1;
  const inIf = (x: number) => x >= ifF - ifBw / 2 && x <= ifF + ifBw / 2;
  const birdies = new Set<string>();
  const resp = new Set<string>();
  const NF = 100001;
  for (let i = 0; i < NF; i++) {
    const f = rfLo + ((rfHi - rfLo) * i) / (NF - 1);
    const lo = f + sg * ifF;
    for (let m = 0; m <= K; m++) for (let n = 0; m + n <= K; n++) {
      if (m + n === 0 || (m === 1 && n === 1)) continue;
      if (inIf(Math.abs(m * lo - n * f)) || (m > 0 && n > 0 && inIf(m * lo + n * f))) birdies.add(`${m},${n}`);
    }
  }
  const NT = 201, NS = 4001;
  for (let i = 0; i < NT; i++) {
    const f = rfLo + ((rfHi - rfLo) * i) / (NT - 1);
    const lo = f + sg * ifF;
    for (let j = 0; j < NS; j++) {
      const fs = rfLo + ((rfHi - rfLo) * j) / (NS - 1);
      for (let m = 0; m <= K; m++) for (let n = 1; m + n <= K; n++) {
        if (m === 1 && n === 1 && Math.abs(fs - f) <= ifBw / 2 + 1e-9) continue; // wanted
        if (inIf(Math.abs(m * lo - n * fs)) || (m > 0 && inIf(m * lo + n * fs))) resp.add(`${m},${n}`);
      }
    }
  }
  return { birdies, resp };
}

describe('spur core', () => {
  it('solveLinear handles slopes of both signs and zero', () => {
    expect(solveLinear(2, 0, 2, 4, 0, 10)).toEqual([1, 2]);
    expect(solveLinear(-1, 10, 2, 4, 0, 10)).toEqual([6, 8]);
    expect(solveLinear(0, 3, 2, 4, 0, 10)).toEqual([0, 10]);
    expect(solveLinear(0, 5, 2, 4, 0, 10)).toBeNull();
  });
  it('FM broadcast, 10.7 MHz IF, high side: image 109.4–129.4 MHz, half-IF at RF + 5.35 MHz', () => {
    const p = findSpurs(88, 108, 10.7, 0.2, 5, 'high');
    expect(p.imageLo).toBeCloseTo(109.4, 9);
    expect(p.imageHi).toBeCloseTo(129.4, 9);
    expect(p.spurs.some((s) => s.kind === 'image')).toBe(false);
    // the 2×2 product 2·LO − 2·RF = IF: fs = f + 5.35, in band while f ≤ 108 − 5.35 (+ half the IF window / 2)
    const h = p.spurs.find((s) => s.kind === 'response' && s.m === 2 && s.n === 2 && s.product.startsWith('2·LO − 2·RF'))!;
    expect(h).toBeDefined();
    expect(h.a).toBeCloseTo(1, 12);
    expect(h.b).toBeCloseTo(5.35, 9);
    expect(h.fFrom).toBeCloseTo(88, 9);
    expect(h.fTo).toBeCloseTo(102.65 + 0.05, 9);
    expect(h.rej).toBe(rejectionDbc(2, 2));
  });
  it('an image inside the band is found when the IF is small', () => {
    const p = findSpurs(144, 148, 0.455, 0.01, 3, 'high');
    const im = p.spurs.find((s) => s.kind === 'image')!;
    expect(im.b).toBeCloseTo(0.91, 9);
    expect(im.fTo).toBeCloseTo(148 - 0.91 + 0.005, 9);
  });
  for (const side of ['high', 'low'] as Side[]) {
    it(`interval solution agrees with a brute-force sweep (${side} side)`, () => {
      const [lo, hi, IF, bw, K] = [88, 108, 10.7, 0.2, 5] as const;
      const p = findSpurs(lo, hi, IF, bw, K, side);
      const b = brute(lo, hi, IF, bw, K, side);
      const ib = new Set(p.spurs.filter((s) => s.kind === 'birdie').map((s) => `${s.m},${s.n}`));
      const ir = new Set(p.spurs.filter((s) => s.kind !== 'birdie').map((s) => `${s.m},${s.n}`));
      expect([...b.birdies].sort()).toEqual([...ib].sort());
      expect([...b.resp].sort()).toEqual([...ir].sort());
    });
  }
});

describe('spur tool', () => {
  it('runs every preset', () => {
    for (const p of spurTool.presets) {
      const r = run(p.values);
      expect(r.charts.length).toBe(3);
      expect(Number.isFinite(r.outputs.spurCount!)).toBe(true);
      expect(Number.isFinite(r.outputs.imageMHz!)).toBe(true);
    }
  });
  it('auto picks the side with the lower weighted score', () => {
    const r = run({ rfLo: 88, rfHi: 108, ifF: 10.7, ifBw: 0.2, order: 5, injection: 'auto' });
    const hi = findSpurs(88, 108, 10.7, 0.2, 5, 'high');
    const lo = findSpurs(88, 108, 10.7, 0.2, 5, 'low');
    expect(r.data.side).toBe(hi.score <= lo.score ? 'high' : 'low');
  });
  it('throws for impossible low-side injection and an IF bandwidth wider than the IF', () => {
    expect(() => run({ rfLo: 1.8, rfHi: 30, ifF: 45, injection: 'low' })).toThrow(/Low-side/);
    expect(() => run({ ifF: 10.7, ifBw: 20 })).toThrow(/bandwidth/);
  });
  it('finishes in under 1.5 s at the largest inputs', () => {
    const t = performance.now();
    run({ rfLo: 0.01, rfHi: 6000, ifF: 3000, ifBw: 500, order: 9, injection: 'auto' });
    run({ rfLo: 3000, rfHi: 6000, ifF: 0.01, ifBw: 0.0001, order: 9, injection: 'auto' });
    expect((performance.now() - t) / 2).toBeLessThan(1500);
  });
  it('rejects out-of-range inputs', () => {
    expect(() => validateInputs(spurTool.fields, { order: 10 }, 'strict')).toThrow();
    expect(() => validateInputs(spurTool.fields, { injection: 'both' }, 'strict')).toThrow();
  });
});
