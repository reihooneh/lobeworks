import { describe, it, expect } from 'vitest';
import { skywaveTool, traceRay, qpRangeExact, mufFor, makeProfile, skipAt, RE, type Iono } from '../../src/tools/skywave.js';
import { validateInputs } from '../../src/core/validate.js';

const qp: Iono = { foF2: 7, hm: 300, ym: 100, layer: 'qp' };
const ch: Iono = { foF2: 7, hm: 300, ym: 100, layer: 'chapman' };

describe('skywave ray tracer', () => {
  it('reflects a vertical ray only when f < foF2, at the height where f_N = f', () => {
    for (const io of [qp, ch]) {
      const p = makeProfile(io);
      for (const f of [3, 5, 6.5]) {
        const ray = traceRay(io, f, 90, false, p);
        expect(ray.fate).toBe('ground');
        expect(ray.rangeKm).toBeCloseTo(0, 6);
        // Analytic height where f_N(h) = f, by bisection on the profile itself.
        let lo = p.rb;
        let hi = p.rm;
        for (let i = 0; i < 80; i++) {
          const m = 0.5 * (lo + hi);
          if (p.fn2(m) < f * f) lo = m;
          else hi = m;
        }
        expect(Math.abs(ray.apexKm - (lo - RE))).toBeLessThan(0.05);
      }
      expect(traceRay(io, 7.2, 90, false, p).fate).toBe('escape');
      expect(traceRay(io, 9, 90, false, p).fate).toBe('escape');
    }
  });

  it('conserves Bouguer r·n·cos β to 1e-6 along rays', () => {
    for (const io of [qp, ch]) {
      for (const e of [1, 10, 25, 40]) {
        const ray = traceRay(io, 12, e);
        expect(ray.bouguerErr).toBeLessThan(1e-6);
      }
    }
  });

  it('matches the Croft–Hoogasian closed form for a quasi-parabolic layer within 1 %', () => {
    let worst = 0;
    for (const f of [5, 10, 14, 18]) {
      for (const e of [3, 8, 15, 25, 35]) {
        const exact = qpRangeExact(qp, f, e);
        const ray = traceRay(qp, f, e);
        if (!Number.isFinite(exact)) {
          expect(ray.fate).not.toBe('ground');
          continue;
        }
        expect(ray.fate).toBe('ground');
        worst = Math.max(worst, Math.abs(ray.rangeKm - exact) / exact);
      }
    }
    expect(worst).toBeLessThan(1e-4); // well inside the 1 % target
  });

  it('follows the secant law for a thin layer at short range', () => {
    const thin: Iono = { foF2: 5, hm: 300, ym: 10, layer: 'qp' };
    const D = 400;
    const muf = mufFor(thin, D).muf;
    // Secant law with the incidence angle at the layer for the curved Earth (Davies 1990, §6.2).
    const h = thin.hm;
    const half = D / 2 / RE;
    const sinPhi = (RE * Math.sin(half)) / Math.sqrt(RE * RE + (RE + h) ** 2 - 2 * RE * (RE + h) * Math.cos(half));
    const sec = 1 / Math.sqrt(1 - sinPhi * sinPhi);
    expect(Math.abs(muf / (thin.foF2 * sec) - 1)).toBeLessThan(0.03);
  });

  it('skip distance grows with frequency and is zero below foF2', () => {
    expect(skipAt(ch, 6).skipKm).toBe(0);
    const a = skipAt(ch, 10).skipKm;
    const b = skipAt(ch, 14).skipKm;
    expect(a).toBeGreaterThan(0);
    expect(b).toBeGreaterThan(a);
  });

  it('runs every preset', () => {
    for (const p of skywaveTool.presets) {
      const { values } = validateInputs(skywaveTool.fields, p.values);
      const r = skywaveTool.run(values);
      expect(r.outputs.mufMHz).toBeGreaterThan(0);
      expect(r.charts.length).toBe(4);
    }
  });

  it('finishes in time at the largest inputs', () => {
    const { values } = validateInputs(skywaveTool.fields, { freq: 30, foF2: 15, hmF2: 450, ym: 150, layer: 'chapman', range: 4000, elevMin: 0, elevMax: 90, rays: 60 });
    let t0 = performance.now();
    skywaveTool.run(values);
    expect(performance.now() - t0).toBeLessThan(1500);
    const { values: v2 } = validateInputs(skywaveTool.fields, { freq: 1, foF2: 15, hmF2: 450, ym: 150, layer: 'chapman', range: 4000, elevMin: 0, elevMax: 90, rays: 60 });
    t0 = performance.now();
    skywaveTool.run(v2);
    expect(performance.now() - t0).toBeLessThan(1500);
  });

  it('rejects invalid input', () => {
    expect(() => validateInputs(skywaveTool.fields, { foF2: 40 })).toThrow();
    const { values } = validateInputs(skywaveTool.fields, { elevMin: 50, elevMax: 10 });
    expect(() => skywaveTool.run(values)).toThrow(/elevation/);
  });
});
