import { describe, it, expect } from 'vitest';
import { microstripTool, analyseHJ, synthWidth, wheelerZ0, eeffDispersion, conductorLossDbPerM, dielectricLossDbPerM } from '../../src/tools/microstrip.js';
import { validateInputs } from '../../src/core/validate.js';

const run = (v: Record<string, unknown>) => microstripTool.run(validateInputs(microstripTool.fields, v).values);

describe('microstrip', () => {
  it('published 50 Ω widths: FR-4 (4.4, 1.6 mm) ≈ 3.0–3.1 mm; RT/duroid 5880 (2.2, 0.787 mm) ≈ 2.4 mm', () => {
    const w1 = synthWidth(50, 1.6e-3, 0, 4.4) * 1000;
    expect(w1).toBeGreaterThan(2.95);
    expect(w1).toBeLessThan(3.15);
    const w2 = synthWidth(50, 0.787e-3, 0, 2.2) * 1000;
    expect(w2).toBeGreaterThan(2.3);
    expect(w2).toBeLessThan(2.5);
    // 35 µm copper makes the trace a little narrower for the same impedance.
    expect(synthWidth(50, 1.6e-3, 35e-6, 4.4) * 1000).toBeLessThan(w1);
  });

  it('Pozar Example 3.7: εr 2.20, h 0.127 cm, 50 Ω → W/h ≈ 3.081, W ≈ 0.391 cm, ε_eff ≈ 1.87', () => {
    const h = 0.127e-2;
    const w = synthWidth(50, h, 0, 2.2);
    expect(Math.abs(w / h / 3.081 - 1)).toBeLessThan(0.02);
    expect(Math.abs(w * 100 - 0.391)).toBeLessThan(0.008);
    expect(analyseHJ(w, h, 0, 2.2).eeff).toBeCloseTo(1.87, 1);
  });

  it('synthesis then analysis round-trips within 0.01 Ω', () => {
    for (const er of [1, 2.2, 3.55, 4.4, 9.8, 20])
      for (const z of [15, 30, 50, 75, 110, 140])
        for (const [h, t] of [[1.6e-3, 35e-6], [0.2e-3, 18e-6], [0.635e-3, 5e-6]] as const) {
          let w: number;
          try {
            w = synthWidth(z, h, t, er);
          } catch {
            continue; // outside the reachable range for this board
          }
          expect(Math.abs(analyseHJ(w, h, t, er).z0 - z)).toBeLessThan(0.01);
        }
  });

  it('Hammerstad–Jensen and Wheeler 1977 agree within 1 %', () => {
    for (const er of [2.2, 3.55, 4.4, 9.8])
      for (const u of [0.2, 0.5, 1, 2, 5, 10]) {
        const hj = analyseHJ(u, 1, 0, er).z0;
        const wh = wheelerZ0(u, 1, er);
        expect(Math.abs(wh / hj - 1)).toBeLessThan(0.01);
      }
  });

  it('air line: ε_eff = 1 and dispersion leaves it at 1; dispersion is monotone toward εr', () => {
    const s = analyseHJ(1, 1, 0, 1);
    expect(s.eeff).toBeCloseTo(1, 12);
    expect(eeffDispersion(1, 1, 1, 50, 1)).toBeCloseTo(1, 12);
    const st = analyseHJ(3e-3, 1.6e-3, 0, 4.4);
    let prev = st.eeff;
    for (const f of [1, 5, 10, 15]) {
      const e = eeffDispersion(st.eeff, 4.4, 3 / 1.6, f, 1.6);
      expect(e).toBeGreaterThanOrEqual(prev);
      expect(e).toBeLessThan(4.4);
      prev = e;
    }
  });

  it('losses: wide-strip copper loss approaches the parallel-plate value R_s/(Z0 W); dielectric loss ∝ f', () => {
    const h = 0.1e-3;
    const w = 3e-3; // W/h = 30
    const t = 35e-6;
    const s = analyseHJ(w, h, t, 2.2);
    const f = 10e9;
    const rs = Math.sqrt((Math.PI * f * 4e-7 * Math.PI) / 5.8e7);
    const pp = (rs / (s.z0 * w)) * (20 / Math.LN10);
    const ac = conductorLossDbPerM(w, h, t, s.z0, s.eeff, f);
    expect(ac / pp).toBeGreaterThan(0.8);
    expect(ac / pp).toBeLessThan(1.4);
    expect(dielectricLossDbPerM(4.4, 3.3, 0.02, 2e9) / dielectricLossDbPerM(4.4, 3.3, 0.02, 1e9)).toBeCloseTo(2, 12);
    // FR-4 1.6 mm, 50 Ω at 1 GHz: total ≈ 3 dB/m is the usual rule of thumb (≈ 0.08 dB/inch).
    const r = run({ z0: 50, er: 4.4, h: 1.6, t: 35, freq: 1, tanD: 0.02 });
    expect(r.outputs.lossDbPerM!).toBeGreaterThan(2.5);
    expect(r.outputs.lossDbPerM!).toBeLessThan(4);
  });

  it('every preset runs with finite outputs', () => {
    for (const p of microstripTool.presets) {
      const r = microstripTool.run(validateInputs(microstripTool.fields, p.values).values);
      for (const k of ['widthMm', 'eeff', 'lossDbPerM']) expect(Number.isFinite(r.outputs[k]!)).toBe(true);
      expect(r.steps.length).toBeGreaterThanOrEqual(4);
    }
  });

  it('throws a plain message for an unreachable impedance', () => {
    expect(() => run({ z0: 150, er: 20, h: 1, t: 35 })).toThrow(/cannot be made/);
  });

  it('runs in under 1.5 s at extreme inputs', () => {
    const t0 = performance.now();
    run({ z0: 100, er: 20, h: 10, t: 105, freq: 100, tanD: 0.05 });
    run({ z0: 150, er: 1, h: 10, t: 105, freq: 100, tanD: 0.05 });
    run({ z0: 10, er: 20, h: 0.05, t: 1, freq: 0.001, tanD: 0 });
    expect(performance.now() - t0).toBeLessThan(1500);
  });

  it('rejects invalid input in strict mode', () => {
    expect(() => validateInputs(microstripTool.fields, { er: 0.5 })).toThrow();
  });
});
