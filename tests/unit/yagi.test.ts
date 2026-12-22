import { describe, it, expect } from 'vitest';
import { yagiTool } from '../../src/tools/yagi.js';
import { validateInputs } from '../../src/core/validate.js';
import { optimiseYagi, scoreDesign, textbookYagi, yagiModel, squeeze, YAGI_GOALS, type YagiSpec } from '../../src/em/yagi.js';
import { solve } from '../../src/em/wire.js';

const spec = (o: Partial<YagiSpec> = {}): YagiSpec => ({
  freqMHz: 144.3,
  elements: 3,
  boomMax: 0.9,
  radiusMm: 4,
  z0: 50,
  ...YAGI_GOALS.balanced!,
  seed: 1,
  budgetMs: 2500,
  generations: 400,
  ...o,
});

describe('yagi core', () => {
  it('puts a node at the centre of the driven element (feed exactly centred)', () => {
    const t = textbookYagi(spec());
    const s = solve(yagiModel(t.lengths, t.positions, 4), 144.3e6);
    const feedBasis = s.bases.filter((b) => b.wire === 1 && Math.abs(b.t - 0.5) < 1e-12);
    expect(feedBasis.length).toBe(1);
  });

  it('squeezes spacings to the boom without going below 0.08 λ', () => {
    const sp = squeeze([0.4, 0.3, 0.1], 0.5);
    expect(sp.reduce((a, b) => a + b, 0)).toBeCloseTo(0.5, 12);
    for (const s of sp) expect(s).toBeGreaterThanOrEqual(0.08 - 1e-12);
  });

  it('beats or equals the textbook seed and gives a sensible 3-element beam', () => {
    const sp = spec();
    const t = textbookYagi(sp);
    const seedScore = scoreDesign(sp, t.lengths, t.positions).score;
    const r = optimiseYagi(sp);
    expect(r.score).toBeLessThanOrEqual(seedScore + 1e-9);
    expect(r.seedScore).toBeCloseTo(seedScore, 9);
    expect(r.gainDbi).toBeGreaterThan(6.5);
    expect(r.gainDbi).toBeLessThan(9.5);
    expect(r.fb).toBeGreaterThan(10);
    // history is monotone non-increasing
    for (let i = 1; i < r.history.length; i++) expect(r.history[i]!).toBeLessThanOrEqual(r.history[i - 1]! + 1e-12);
  });

  it('is repeatable with the same seed (generation-limited run)', () => {
    const sp = spec({ generations: 4, budgetMs: 60000 });
    const a = optimiseYagi(sp);
    const b = optimiseYagi(sp);
    expect(a.lengths).toEqual(b.lengths);
    expect(a.positions).toEqual(b.positions);
    expect(a.history).toEqual(b.history);
  });

  it('respects the boom limit', () => {
    for (const boomMax of [0.55, 0.8]) {
      const r = optimiseYagi(spec({ elements: 4, boomMax, budgetMs: 1200 }));
      expect(r.positions[3]!).toBeLessThanOrEqual(boomMax + 1e-9);
      for (let i = 1; i < 4; i++) expect(r.positions[i]! - r.positions[i - 1]!).toBeGreaterThanOrEqual(0.08 * (299792458 / 144.3e6) - 1e-9);
    }
  });

  it('refuses a boom too short or elements too fat', () => {
    expect(() => optimiseYagi(spec({ elements: 8, boomMax: 0.5 }))).toThrow(/Boom too short/);
    expect(() => optimiseYagi(spec({ freqMHz: 3000, radiusMm: 5, boomMax: 1 }))).toThrow(/too fat/);
  });
});

describe('yagi tool', () => {
  it('runs every preset', () => {
    for (const p of yagiTool.presets) {
      const { values } = validateInputs(yagiTool.fields, p.values);
      const r = yagiTool.run(values);
      expect(r.metrics.length).toBeGreaterThan(3);
      expect(r.charts.length).toBe(4);
      expect(r.pattern).toBeDefined();
      const n = values.elements as number;
      expect(r.outputs.n).toBe(n);
      for (let i = 1; i <= n; i++) {
        expect(r.outputs[`L${i}`]).toBeGreaterThan(0);
        expect(r.outputs[`X${i}`]).toBeGreaterThanOrEqual(0);
      }
      expect(r.outputs.boom!).toBeLessThanOrEqual((values.boomMax as number) + 1e-9);
    }
  }, 30000);

  it('chains to the wire solver with a model that reproduces the impedance', () => {
    const { values } = validateInputs(yagiTool.fields, { budget: 1 });
    const r = yagiTool.run(values);
    const ch = yagiTool.chains!.find((c) => c.to === 'wire')!;
    const w = ch.map(r.outputs);
    const rows = w.wires as number[][];
    expect(rows.length).toBe(3);
    expect(w.feedWire).toBe(2);
    const s = solve(
      { wires: rows.map((q) => ({ a: [q[0]!, q[1]!, q[2]!], b: [q[3]!, q[4]!, q[5]!], radius: q[6]! / 1000, segments: q[7]! })), ground: false, feed: { wire: 1, at: 0.5 } },
      (w.freq as number) * 1e6,
    );
    expect(Math.abs(s.zin.re - r.outputs.zRe!)).toBeLessThan(1);
    expect(Math.abs(s.zin.im - r.outputs.zIm!)).toBeLessThan(1);
    const lm = yagiTool.chains!.find((c) => c.to === 'lmatch')!.map(r.outputs);
    expect(Object.keys(lm).sort()).toEqual(['freq', 'zr', 'zx']);
  }, 20000);

  it('honours the largest budget with the largest model (within +1.5 s)', () => {
    const { values } = validateInputs(yagiTool.fields, { freq: 50, elements: 8, boomMax: 40, radius: 20, budget: 8 });
    const t = Date.now();
    yagiTool.run(values);
    expect(Date.now() - t).toBeLessThan(8000 + 1500);
  }, 20000);

  it('rejects out-of-range inputs', () => {
    expect(() => validateInputs(yagiTool.fields, { elements: 9 })).toThrow();
    expect(() => validateInputs(yagiTool.fields, { budget: 20 })).toThrow();
  });
});
