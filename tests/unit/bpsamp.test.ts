import { describe, it, expect } from 'vitest';
import { bpsampTool, sampleZones, zoneOf, bruteValid, fold, landing, quantSnr, jitterSnr, combineSnr } from '../../src/tools/bpsamp.js';
import { validateInputs } from '../../src/core/validate.js';
import { Rng } from '../../src/core/rng.js';

describe('bandpass sampling zones', () => {
  it('20–25 MHz: n max = 5 and the published ranges', () => {
    const z = sampleZones(20, 25);
    expect(z.map((q) => q.n)).toEqual([1, 2, 3, 4, 5]);
    const exp = [[50, Infinity], [25, 40], [50 / 3, 20], [12.5, 40 / 3], [10, 10]];
    z.forEach((q, i) => {
      expect(q.lo).toBeCloseTo(exp[i]![0]!, 10);
      if (Number.isFinite(exp[i]![1]!)) expect(q.hi).toBeCloseTo(exp[i]![1]!, 10);
      else expect(q.hi).toBe(Infinity);
    });
    for (const [fs, ok] of [[10, true], [11, false], [13, true], [14, false], [18, true], [22, false], [30, true], [45, false], [60, true]] as const) {
      expect(!!zoneOf(20, 25, fs)).toBe(ok);
      expect(bruteValid(20, 25, fs)).toBe(ok);
    }
  });

  it("Lyons' example (fc = 20 MHz, B = 5 MHz): 11.25–11.67, 15–17.5, 22.5–35, ≥ 45 MHz", () => {
    const z = sampleZones(17.5, 22.5).sort((a, b) => a.lo - b.lo);
    expect(z.map((q) => [q.lo, q.hi])).toEqual([
      [11.25, 35 / 3],
      [15, 17.5],
      [22.5, 35],
      [45, Infinity],
    ]);
  });

  it('brute-force fold check agrees with the zone formula on random cases', () => {
    const rng = new Rng(2024);
    let tested = 0;
    for (let t = 0; t < 600; t++) {
      const fl = 1 + rng.next() * 500;
      const B = (0.02 + rng.next() * 0.5) * fl;
      const fh = fl + B;
      const fs = 2 * B + rng.next() * 2.2 * fh;
      // Skip cases where a fold point falls within B/500 of an edge (sampling resolution).
      const k1 = (2 * fl) / fs;
      const k2 = (2 * fh) / fs;
      const near = (x: number): boolean => Math.abs(x - Math.round(x)) * (fs / 2) < B / 500;
      if (near(k1) || near(k2)) continue;
      tested++;
      expect(bruteValid(fl, fh, fs)).toBe(!!zoneOf(fl, fh, fs));
    }
    expect(tested).toBeGreaterThan(400);
  });

  it('folds into the right place and inverts in even zones', () => {
    expect(landing(20, 25, 13, 4)).toEqual({ lo: 1, hi: 6, inverted: true });
    expect(fold(20, 13)).toBeCloseTo(6, 12);
    expect(fold(25, 13)).toBeCloseTo(1, 12);
    const l = landing(20, 25, 18, 3);
    expect(l.inverted).toBe(false);
    expect(l.lo).toBeCloseTo(fold(20, 18), 12);
  });

  it('ADC SNR: 6.02N + 1.76 and the jitter limit', () => {
    expect(quantSnr(12)).toBeCloseTo(74.0, 1);
    expect(quantSnr(16)).toBeCloseTo(98.08, 2);
    expect(jitterSnr(100e6, 1e-12)).toBeCloseTo(64.04, 2);
    expect(combineSnr(70, 70)).toBeCloseTo(70 - 10 * Math.log10(2), 10);
  });
});

describe('bpsamp tool', () => {
  it('textbook preset picks 10 MHz in zone 5', () => {
    const { values } = validateInputs(bpsampTool.fields, bpsampTool.presets[0]!.values);
    const r = bpsampTool.run(values);
    expect(r.outputs.fsMHz).toBeCloseTo(10, 10);
    expect(r.outputs.zone).toBe(5);
  });

  it('runs every preset and the chosen rate passes the brute check', () => {
    for (const p of bpsampTool.presets) {
      const { values } = validateInputs(bpsampTool.fields, p.values);
      const r = bpsampTool.run(values);
      expect(bruteValid(values.fl as number, values.fh as number, r.outputs.fsMHz!)).toBe(true);
      expect(r.outputs.fsMHz).toBeLessThanOrEqual(values.fsMax as number);
    }
  });

  it('finishes in time at the largest inputs', () => {
    const { values } = validateInputs(bpsampTool.fields, { fl: 5999.99, fh: 6000, guard: 0, bits: 18, jitter: 100, fsMax: 10000 });
    const t0 = performance.now();
    bpsampTool.run(values);
    expect(performance.now() - t0).toBeLessThan(1500);
  });

  it('rejects impossible input', () => {
    expect(() => validateInputs(bpsampTool.fields, { bits: 30 })).toThrow();
    const { values } = validateInputs(bpsampTool.fields, { fl: 30, fh: 20 });
    expect(() => bpsampTool.run(values)).toThrow(/upper band edge/);
    const { values: v2 } = validateInputs(bpsampTool.fields, { fl: 900, fh: 1000, fsMax: 50 });
    expect(() => bpsampTool.run(v2)).toThrow(/No valid sample rate/);
  });
});
