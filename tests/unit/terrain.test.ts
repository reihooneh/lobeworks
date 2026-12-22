import { describe, it, expect } from 'vitest';
import { terrainTool, buildPath, deygout, bullington, earthBulge, fresnelV, fresnelRadius } from '../../src/tools/terrain.js';
import { knifeEdgeLoss } from '../../src/core/special.js';
import { validateInputs } from '../../src/core/validate.js';

const C0 = 299792458;

describe('terrain core', () => {
  it('J(v) matches the ITU-R P.526 values', () => {
    expect(knifeEdgeLoss(0)).toBeCloseTo(6.03, 2);
    // J(1) = 6.9 + 20 log10(√(0.81+1) + 0.9) = 13.90 dB; J(2.4) = 6.9 + 20 log10(√(5.29+1) + 2.3) = 20.53 dB
    expect(knifeEdgeLoss(1)).toBeCloseTo(6.9 + 20 * Math.log10(Math.sqrt(1.81) + 0.9), 10);
    expect(knifeEdgeLoss(1)).toBeCloseTo(13.9, 1);
    expect(knifeEdgeLoss(2.4)).toBeCloseTo(20.5, 1);
    // large-v asymptote 13 + 20 log v
    expect(knifeEdgeLoss(20)).toBeCloseTo(13 + 20 * Math.log10(20), 0);
  });

  it('grazing single edge (v = 0) costs about 6 dB, and Deygout equals the single knife edge', () => {
    // flat datum, very large k so bulge ≈ 0: an edge exactly on the line
    const rows = [[0, 0], [5, 30], [10, 0]];
    const p = buildPath(rows, 30 - 0, 30, 4, 1000);
    // remove the (small) bulge contribution by adjusting the edge to sit on the line
    const bulge = p.bulge[1]!;
    const p0 = buildPath([[0, 0], [5, 30 - bulge], [10, 0]], 30, 30, 4, 1000);
    const d = deygout(p0);
    expect(d.edges.length).toBe(1);
    expect(d.edges[0]!.v).toBeCloseTo(0, 9);
    expect(d.total).toBeCloseTo(6.03, 2);
    // an edge 20 m above the line
    const lam = C0 / 1e9;
    const p2 = buildPath([[0, 0], [3, 50 - earthBulge(3000, 7000, 4)], [10, 0]], 30, 30, 4, 1000);
    const v = fresnelV(20, lam, 3000, 7000);
    expect(deygout(p2).total).toBeCloseTo(knifeEdgeLoss(v), 9);
    expect(bullington(p2).loss).toBeCloseTo(knifeEdgeLoss(v), 9);
    expect(p).toBeDefined();
  });

  it('symmetric two-edge path: main edge plus the sub-path edge, symmetric under reversal', () => {
    const k = 4 / 3;
    const rows = [[0, 0], [4, 60], [8, 60], [12, 0]];
    const f = 900;
    const p = buildPath(rows, 20, 20, k, f);
    const d = deygout(p);
    expect(d.edges.length).toBe(2);
    const lam = C0 / 900e6;
    // hand calculation: main edge on the full path, then the other edge on the sub-path main-edge → far antenna
    const g = (x: number) => (x === 4000 || x === 8000 ? 60 : 0) + earthBulge(x, 12000 - x, k);
    const vMain = fresnelV(g(4000) - 20, lam, 4000, 8000);
    const main = d.edges.find((e) => e.level === 'main')!;
    expect(main.v).toBeCloseTo(vMain, 9);
    // sub-path from edge (at 4 km, height g(4000)) to Rx antenna (20 m at 12 km)
    const line = g(4000) + ((20 - g(4000)) * 4000) / 8000;
    const vSub = fresnelV(g(8000) - line, lam, 4000, 4000);
    expect(d.total).toBeCloseTo(knifeEdgeLoss(vMain) + knifeEdgeLoss(vSub), 9);
    const rev = buildPath(rows.map(([x, h]) => [12 - x!, h!]).reverse(), 20, 20, k, f);
    expect(deygout(rev).total).toBeCloseTo(d.total, 9);
    // Bullington is one edge in the middle: less loss than Deygout here
    expect(bullington(p).loss).toBeLessThan(d.total);
    expect(bullington(p).dBull).toBeCloseTo(6000, 6);
  });

  it('Earth bulge: d1 d2 / (2kR)', () => {
    expect(earthBulge(25000, 25000, 4 / 3)).toBeCloseTo((25000 * 25000) / (2 * (4 / 3) * 6371e3), 9);
    expect(earthBulge(25000, 25000, 4 / 3)).toBeCloseTo(36.79, 2);
    // classic rule h = d1 d2 / 12.74 k (km, m)
    expect(earthBulge(10000, 30000, 1)).toBeCloseTo((10 * 30) / 12.742, 2);
    expect(fresnelRadius(0.1, 5000, 5000)).toBeCloseTo(Math.sqrt(250), 9);
  });

  it('refuses a profile whose distances do not increase', () => {
    const vals = { ...terrainTool.presets[0]!.values, profile: [[0, 0], [5, 10], [5, 20], [10, 0]] };
    const { values } = validateInputs(terrainTool.fields, vals);
    expect(() => terrainTool.run(values)).toThrow(/must increase/);
  });
});

describe('terrain tool', () => {
  it('runs every preset', () => {
    expect(terrainTool.presets.length).toBeGreaterThanOrEqual(3);
    for (const p of terrainTool.presets) {
      const { values } = validateInputs(terrainTool.fields, p.values);
      const r = terrainTool.run(values);
      expect(r.charts.length).toBe(2);
      for (const k of ['diffLossDb', 'distKm', 'clearance', 'freqMHz']) expect(Number.isFinite(r.outputs[k])).toBe(true);
      const ch = terrainTool.chains![0]!.map(r.outputs);
      expect(ch.extra).toBeCloseTo(r.outputs.diffLossDb!, 2);
    }
  });

  it('sea path is clear and costs nothing; ridge and hills cost loss', () => {
    const run = (i: number) => terrainTool.run(validateInputs(terrainTool.fields, terrainTool.presets[i]!.values).values).outputs;
    expect(run(0).clearance).toBeGreaterThan(0.6);
    expect(run(0).diffLossDb).toBe(0);
    expect(run(1).diffLossDb).toBeGreaterThan(6);
    expect(run(2).diffLossDb).toBeGreaterThan(10);
  });

  it('finishes quickly at the largest inputs', () => {
    const profile = Array.from({ length: 200 }, (_, i) => [i * (200 / 199), 1000 + 400 * Math.sin(i / 7) + 300 * Math.cos(i / 3)]);
    const t0 = performance.now();
    terrainTool.run(validateInputs(terrainTool.fields, { freq: 100000, h1: 1000, h2: 1000, k: 0.5, method: 'deygout', profile }).values);
    expect(performance.now() - t0).toBeLessThan(1500);
  });

  it('rejects invalid input', () => {
    expect(() => validateInputs(terrainTool.fields, { profile: [[0, 0]] })).toThrow();
    expect(() => validateInputs(terrainTool.fields, { k: 10 })).toThrow();
  });
});
