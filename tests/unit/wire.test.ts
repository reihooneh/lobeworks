import { describe, it, expect } from 'vitest';
import { solve, inputPower, radiatedPower, gainDbi, C0, validateModel } from '../../src/em/wire.js';
import { wireTool } from '../../src/tools/wire.js';
import { validateInputs } from '../../src/core/validate.js';

const dipole = (a: number, n: number, L = 0.5) =>
  solve({ wires: [{ a: [0, 0, -L / 2], b: [0, 0, L / 2], radius: a, segments: n }], ground: false, feed: { wire: 0, at: 0.5 } }, C0);

describe('method of moments', () => {
  it('thin half-wave dipole approaches 73 + j42.5 Ω', () => {
    const s = dipole(1e-5, 61);
    expect(s.zin.re).toBeGreaterThan(70);
    expect(s.zin.re).toBeLessThan(80);
    expect(s.zin.im).toBeGreaterThan(38);
    expect(s.zin.im).toBeLessThan(48);
  });
  it('converges as segments double', () => {
    const a = dipole(1e-3, 31);
    const b = dipole(1e-3, 61);
    expect(Math.abs(a.zin.re - b.zin.re) / b.zin.re).toBeLessThan(0.03);
  });
  it('half-wave dipole gain is 2.15 dBi broadside and zero off the ends', () => {
    const s = dipole(1e-4, 41);
    expect(gainDbi(s, 90, 0)).toBeCloseTo(2.15, 1);
    expect(gainDbi(s, 0.01, 0)).toBeLessThan(-40);
  });
  it('radiated power equals input power (energy conservation)', () => {
    const s = dipole(1e-3, 41, 0.7);
    expect(radiatedPower(s) / inputPower(s)).toBeCloseTo(1, 2);
  });
  it('short dipole radiation resistance ≈ 20π²(L/λ)²', () => {
    const s = dipole(1e-5, 21, 0.05);
    expect(s.zin.re / (20 * Math.PI ** 2 * 0.05 ** 2)).toBeGreaterThan(0.9);
    expect(s.zin.re / (20 * Math.PI ** 2 * 0.05 ** 2)).toBeLessThan(1.05);
  });
  it('monopole over perfect ground has half the dipole impedance and 3 dB more gain', () => {
    const d = dipole(1e-3, 40);
    const m = solve({ wires: [{ a: [0, 0, 0], b: [0, 0, 0.25], radius: 1e-3, segments: 20 }], ground: true, feed: { wire: 0, at: 0 } }, C0);
    expect(m.zin.re / (d.zin.re / 2)).toBeCloseTo(1, 1);
    expect(gainDbi(m, 90, 0) - gainDbi(d, 90, 0)).toBeCloseTo(3.01, 1);
    expect(radiatedPower(m) / inputPower(m)).toBeCloseTo(1, 2);
  });
  it('folded dipole steps the impedance up about four times', () => {
    const { values } = validateInputs(wireTool.fields, wireTool.presets.find((p) => /Folded/.test(p.name))!.values);
    const r = wireTool.run(values);
    expect(r.outputs.zRe).toBeGreaterThan(240);
    expect(r.outputs.zRe).toBeLessThan(360);
  });
  it('flags bad geometry', () => {
    const p = validateModel({ wires: [{ a: [0, 0, 0], b: [0, 0, 0.001], radius: 0.001, segments: 5 }], ground: true, feed: { wire: 3, at: 0 } }, C0);
    expect(p.join(' ')).toMatch(/thin-wire/);
    expect(p.join(' ')).toMatch(/feed wire does not exist/);
  });
  it('every preset runs, and the largest model finishes quickly', () => {
    for (const pr of wireTool.presets) wireTool.run(validateInputs(wireTool.fields, pr.values).values);
    const rows = Array.from({ length: 12 }, (_, i) => [i * 0.2, -0.5, 0, i * 0.2, 0.5, 0, 2, 25]);
    const t0 = Date.now();
    wireTool.run(validateInputs(wireTool.fields, { freq: 145, wires: rows, feedWire: 1, feedAt: 0.5 }).values);
    expect(Date.now() - t0).toBeLessThan(5000);
  });
  it('rejects invalid input strictly', () => {
    expect(() => validateInputs(wireTool.fields, { freq: -1 })).toThrow();
  });
});
