import { describe, it, expect } from 'vitest';
import { linkTool, fsplDb, noiseDensityDbmHz, riceOutage, rayleighOutage, riceOutageMC, budget } from '../../src/tools/link.js';
import { validateInputs } from '../../src/core/validate.js';
import { wilson } from '../../src/core/rng.js';

// 99.9 % interval so the statistical check does not fail one run in twenty.
const ci = (mc: { p: number; n: number }) => wilson(Math.round(mc.p * mc.n), mc.n, 3.29);

describe('link core', () => {
  it('free-space loss at 1 km, 1 GHz is 92.45 dB and scales 20 dB/decade', () => {
    expect(fsplDb(1, 1000)).toBeCloseTo(92.45, 2);
    expect(fsplDb(10, 1000) - fsplDb(1, 1000)).toBeCloseTo(20, 10);
    expect(fsplDb(1, 10000) - fsplDb(1, 1000)).toBeCloseTo(20, 10);
    // 32.45 + 20 log f(MHz) + 20 log d(km) form
    expect(fsplDb(20, 145)).toBeCloseTo(32.45 + 20 * Math.log10(145) + 20 * Math.log10(20), 2);
  });

  it('kT0 is −174 dBm/Hz', () => {
    expect(noiseDensityDbmHz()).toBeCloseTo(-173.98, 2);
  });

  it('budget adds up and Eb/N0 = SNR + 10 log(B/R)', () => {
    const b = budget({ freq: 1000, ptx: 30, gtx: 10, grx: 10, dist: 1, ltx: 1, lrx: 1, extra: 0, nf: 0, bw: 1000, rate: 100, snrReq: 10 });
    expect(b.prx).toBeCloseTo(30 - 1 + 10 - 92.45 + 10 - 1, 2);
    expect(b.noise).toBeCloseTo(-174 + 60, 1);
    expect(b.ebn0 - b.snr).toBeCloseTo(10, 10);
    expect(b.margin).toBeCloseTo(b.snr - 10, 12);
  });

  it('Rayleigh closed form matches Monte Carlo', () => {
    for (const m of [0, 5, 10, 20]) {
      const p = rayleighOutage(m);
      const mc = riceOutageMC(m, 0, 200000, 7 + m);
      const { lo, hi } = ci(mc);
      expect(p).toBeGreaterThanOrEqual(lo);
      expect(p).toBeLessThanOrEqual(hi);
    }
    expect(rayleighOutage(10)).toBeCloseTo(1 - Math.exp(-0.1), 12);
    expect(rayleighOutage(20)).toBeCloseTo(0.00995, 5); // ≈ 1/M for large M
  });

  it('Rice with K → 0 tends to Rayleigh', () => {
    for (const m of [0, 6, 15]) expect(riceOutage(m, 1e-6)).toBeCloseTo(rayleighOutage(m), 5);
  });

  it('Rice with large K is nearly deterministic', () => {
    const k = 1000; // 30 dB
    expect(riceOutage(3, k)).toBeLessThan(1e-9);
    expect(riceOutage(-3, k)).toBeGreaterThan(1 - 1e-9);
    expect(riceOutage(0, k)).toBeGreaterThan(0.3);
    expect(riceOutage(0, k)).toBeLessThan(0.7);
  });

  it('Marcum-based Rice outage agrees with Monte Carlo within the 95 % interval', () => {
    for (const [m, kDb] of [[5, 3], [10, 6], [8, 10], [3, 0]] as const) {
      const kLin = 10 ** (kDb / 10);
      const p = riceOutage(m, kLin);
      const mc = riceOutageMC(m, kLin, 200000, 100 + m + kDb);
      const { lo, hi } = ci(mc);
      expect(p).toBeGreaterThanOrEqual(lo);
      expect(p).toBeLessThanOrEqual(hi);
    }
  });

  it('Rice outage falls with K at fixed margin', () => {
    expect(riceOutage(10, 10)).toBeLessThan(riceOutage(10, 1));
    expect(riceOutage(10, 1)).toBeLessThan(rayleighOutage(10));
  });
});

describe('link tool', () => {
  it('runs every preset', () => {
    expect(linkTool.presets.length).toBeGreaterThanOrEqual(3);
    for (const p of linkTool.presets) {
      const { values } = validateInputs(linkTool.fields, p.values);
      const r = linkTool.run(values);
      expect(r.charts.length).toBe(3);
      expect(r.steps.length).toBeGreaterThanOrEqual(4);
      for (const k of ['snrDb', 'prxDbm', 'ebn0', 'marginDb', 'outage']) expect(Number.isFinite(r.outputs[k])).toBe(true);
      expect(r.warnings.some((w) => /disagrees/.test(w))).toBe(false);
    }
  });

  it('chains Eb/N0 to the BER tool', () => {
    const { values } = validateInputs(linkTool.fields, linkTool.presets[0]!.values);
    const r = linkTool.run(values);
    const ch = linkTool.chains!.find((c) => c.to === 'ber')!;
    expect(ch.map(r.outputs)).toEqual({ ebn0: Number(Math.min(30, Math.max(-5, r.outputs.ebn0!)).toFixed(2)) });
  });

  it('no fading gives a step outage', () => {
    const base = { ...linkTool.presets[0]!.values, fade: 'none' };
    const r = linkTool.run(validateInputs(linkTool.fields, base).values);
    expect(r.outputs.outage).toBe(r.outputs.marginDb! >= 0 ? 0 : 1);
  });

  it('finishes quickly at the largest inputs', () => {
    const vals = { freq: 100000, ptx: 70, gtx: 60, grx: 60, dist: 1000, ltx: 30, lrx: 30, extra: 200, nf: 30, bw: 1000000, rate: 1000000, snrReq: 50, fade: 'rice', kfac: 30 };
    const t0 = performance.now();
    linkTool.run(validateInputs(linkTool.fields, vals).values);
    expect(performance.now() - t0).toBeLessThan(1500);
  });

  it('rejects out-of-range input', () => {
    expect(() => validateInputs(linkTool.fields, { freq: 0 })).toThrow();
    expect(() => validateInputs(linkTool.fields, { fade: 'nakagami' })).toThrow();
  });
});
