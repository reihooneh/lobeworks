import { describe, it, expect } from 'vitest';
import { cascadeTool, cascade, mdsDbm, sfdrDb, twoTone } from '../../src/tools/cascade.js';
import { validateInputs } from '../../src/core/validate.js';

const run = (v: Record<string, unknown>) => cascadeTool.run(validateInputs(cascadeTool.fields, v).values);

describe('cascade formulas', () => {
  it('single stage is the identity', () => {
    const c = cascade([{ gain: 15, nf: 2.5, oip3: 30 }]);
    expect(c.gainDb).toBeCloseTo(15, 12);
    expect(c.nfDb).toBeCloseTo(2.5, 12);
    expect(c.iip3Dbm).toBeCloseTo(15, 12);
    expect(c.oip3Dbm).toBeCloseTo(30, 12);
  });
  it('textbook Friis example: 10 dB/3 dB then 20 dB/10 dB gives 4.62 dB', () => {
    // F = 1.995 + (10 − 1)/10 = 2.895 → 4.617 dB
    const c = cascade([{ gain: 10, nf: 3, oip3: 30 }, { gain: 20, nf: 10, oip3: 40 }]);
    expect(c.nfDb).toBeCloseTo(4.617, 3);
    expect(c.gainDb).toBeCloseTo(30, 12);
  });
  it('Friis agrees with an independent noise-temperature cascade', () => {
    const st = [{ gain: -2, nf: 2, oip3: 60 }, { gain: 18, nf: 1.1, oip3: 28 }, { gain: -8, nf: 8, oip3: 20 }, { gain: 25, nf: 5, oip3: 33 }];
    // T_e = Σ T_i / G_before with T_i = 290(F_i − 1)
    let g = 1, te = 0;
    for (const s of st) { te += (290 * (10 ** (s.nf / 10) - 1)) / g; g *= 10 ** (s.gain / 10); }
    expect(cascade(st).nfDb).toBeCloseTo(10 * Math.log10(1 + te / 290), 10);
  });
  it('IIP3 cascade example: LNA 20 dB / OIP3 +20 dBm then mixer IIP3 +10 dBm gives −10.41 dBm', () => {
    // 1/IIP3 = 1/1 mW + 100/10 mW = 11 → IIP3 = −10.41 dBm
    const c = cascade([{ gain: 20, nf: 1, oip3: 20 }, { gain: -7, nf: 7, oip3: 3 }]);
    expect(c.iip3Dbm).toBeCloseTo(-10 * Math.log10(11), 10);
  });
  it('MDS and SFDR formulas', () => {
    expect(mdsDbm(0, 1)).toBeCloseTo(-174, 10);
    expect(mdsDbm(6, 3000)).toBeCloseTo(-174 + 34.771 + 6, 2);
    expect(sfdrDb(0, -120)).toBeCloseTo(80, 12);
  });
  it('two-tone cubic simulation matches the analytic cascade with slope 3', () => {
    const st = [{ gain: 20, nf: 0.8, oip3: 32 }, { gain: -2, nf: 2, oip3: 60 }, { gain: -7, nf: 7, oip3: 22 }, { gain: 15, nf: 3, oip3: 35 }];
    const c = cascade(st);
    const p1 = c.iip3Dbm - 50;
    const a = twoTone(st, p1);
    const b = twoTone(st, p1 + 10);
    expect(b.im3 - a.im3).toBeCloseTo(30, 1);
    expect(b.fund - a.fund).toBeCloseTo(10, 2);
    expect(a.im3).toBeCloseTo(3 * p1 - 2 * c.iip3Dbm + c.gainDb, 1);
    expect(a.fund).toBeCloseTo(p1 + c.gainDb, 2);
  });
});

describe('cascade tool', () => {
  it('runs every preset', () => {
    for (const p of cascadeTool.presets) {
      const r = run(p.values);
      expect(r.charts.length).toBe(3);
      for (const k of ['nf', 'gain', 'iip3', 'mds', 'sfdr']) expect(Number.isFinite(r.outputs[k]!)).toBe(true);
    }
  });
  it('chains nf and bw into the link budget', () => {
    const r = run(cascadeTool.presets[1]!.values);
    const m = cascadeTool.chains![0]!.map(r.outputs);
    expect(m.bw).toBe(2.5);
    expect(m.nf as number).toBeCloseTo(r.outputs.nf!, 2);
  });
  it('finishes in under 1.5 s at the largest inputs', () => {
    const rows = Array.from({ length: 10 }, (_, i) => (i % 2 ? [-40, 40, 60] : [60, 0, -30]));
    const t = performance.now();
    run({ stages: rows, bw: 100000, snrMin: 40 });
    run({ stages: Array.from({ length: 10 }, () => [60, 40, 60]), bw: 0.1, snrMin: -30 });
    expect((performance.now() - t) / 2).toBeLessThan(1500);
  });
  it('rejects out-of-range inputs', () => {
    expect(() => validateInputs(cascadeTool.fields, { stages: [[70, 1, 10]] }, 'strict')).toThrow();
    expect(() => validateInputs(cascadeTool.fields, { stages: Array.from({ length: 11 }, () => [10, 1, 10]) }, 'strict')).toThrow();
  });
});
