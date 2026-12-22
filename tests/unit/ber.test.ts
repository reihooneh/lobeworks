import { describe, it, expect } from 'vitest';
import { berTool, berTheory, serQam, requiredEbn0, simulate, shannonEbn0Db, SCHEMES, type ModId } from '../../src/tools/ber.js';
import { validateInputs } from '../../src/core/validate.js';
import { qfunc } from '../../src/core/special.js';

const lin = (db: number): number => 10 ** (db / 10);

describe('ber theory', () => {
  it('BPSK at 9.6 dB is about 1e-5 and QPSK has the same per-bit BER', () => {
    const b = berTheory('bpsk', lin(9.6));
    expect(b).toBeGreaterThan(0.95e-5);
    expect(b).toBeLessThan(1.05e-5);
    for (const d of [0, 4, 8, 12]) expect(berTheory('qpsk', lin(d))).toBeCloseTo(berTheory('bpsk', lin(d)), 14);
    expect(berTheory('bpsk', lin(6))).toBeCloseTo(qfunc(Math.sqrt(2 * lin(6))), 14);
  });

  it('16-QAM at 10 dB: Pb ≈ 1.75e-3, Ps ≈ 7.0e-3 (Proakis square-QAM formula)', () => {
    // Independent closed form for Gray 16-QAM (Cho & Yoon 2002): Pb = ¼[3Q(a) + 2Q(3a) − Q(5a)], a = √(4γ/5).
    const g = lin(10);
    const a = Math.sqrt((4 * g) / 5);
    const ref = 0.25 * (3 * qfunc(a) + 2 * qfunc(3 * a) - qfunc(5 * a));
    expect(berTheory('qam16', g)).toBeCloseTo(ref, 12);
    expect(berTheory('qam16', g)).toBeGreaterThan(1.7e-3);
    expect(berTheory('qam16', g)).toBeLessThan(1.8e-3);
    expect(serQam('qam16', g)).toBeCloseTo(7.0e-3, 4);
  });

  it('Rayleigh BPSK matches ½(1 − √(γ/(1+γ))) and FSK formulas hold', () => {
    for (const d of [0, 10, 20, 30]) {
      const g = lin(d);
      expect(berTheory('bpsk', g, 'rayleigh')).toBeCloseTo(0.5 * (1 - Math.sqrt(g / (1 + g))), 14);
      expect(berTheory('fsk2nc', g)).toBeCloseTo(0.5 * Math.exp(-g / 2), 14);
    }
  });

  it('required Eb/N0 for BPSK at 1e-6 is about 10.5 dB', () => {
    expect(requiredEbn0('bpsk', 1e-6)).toBeCloseTo(10.53, 1);
    expect(requiredEbn0('bpsk', 1e-5)).toBeCloseTo(9.59, 1);
  });

  it('Shannon limit tends to −1.59 dB as η → 0', () => {
    expect(shannonEbn0Db(1e-6)).toBeCloseTo(-1.592, 3);
    expect(shannonEbn0Db(1)).toBeCloseTo(0, 10);
  });

  it('Monte Carlo agrees with theory within the Wilson interval for every scheme and channel', () => {
    const cases: [ModId, number, 'awgn' | 'rayleigh'][] = [
      ['bpsk', 4, 'awgn'], ['qpsk', 4, 'awgn'], ['qam16', 8, 'awgn'], ['qam64', 12, 'awgn'], ['fsk2nc', 8, 'awgn'],
      ['bpsk', 10, 'rayleigh'], ['qam16', 15, 'rayleigh'], ['qam64', 20, 'rayleigh'], ['fsk2nc', 12, 'rayleigh'],
    ];
    let outside = 0;
    for (const [m, d, ch] of cases) {
      const r = simulate(m, d, 200000, ch, 42);
      const th = berTheory(m, lin(d), ch);
      if (!(th >= r.lo && th <= r.hi)) outside++;
      expect(Math.abs(r.ber - th) / th).toBeLessThan(0.15);
    }
    expect(outside).toBeLessThanOrEqual(1);
    expect(Object.keys(SCHEMES).length).toBe(5);
  });
});

describe('ber tool', () => {
  it('runs every preset', () => {
    for (const p of berTool.presets) {
      const { values } = validateInputs(berTool.fields, p.values);
      const r = berTool.run(values);
      expect(r.outputs.ber).toBeGreaterThan(0);
      expect(Number.isFinite(r.outputs.reqEbn0)).toBe(true);
    }
  });

  it('finishes in time at the largest inputs', () => {
    for (const ch of ['awgn', 'rayleigh']) {
      const { values } = validateInputs(berTool.fields, { ebn0: 30, mod: 'qam64', target: 1e-9, bits: 200000, channel: ch, seed: 999999 });
      const t0 = performance.now();
      berTool.run(values);
      expect(performance.now() - t0).toBeLessThan(1500);
    }
  });

  it('rejects invalid input', () => {
    expect(() => validateInputs(berTool.fields, { mod: 'qam256' })).toThrow();
    expect(() => validateInputs(berTool.fields, { target: 0.5 })).toThrow();
  });
});
