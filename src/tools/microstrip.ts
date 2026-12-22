// Tool: microstrip line analysis and synthesis.
import { brent } from '../core/optimise.js';
import { num } from '../core/validate.js';
import { fx, linspace, logspace, metric } from './common.js';
import { emptyResult, type ToolDef } from './types.js';

const C0 = 299792458;
const ETA0 = 376.730313;
const MU0 = 4e-7 * Math.PI;
const SIGMA_CU = 5.8e7;
const NP_TO_DB = 20 / Math.LN10;

/** Hammerstad–Jensen air-line impedance Z01(u) for zero thickness. */
const z01 = (u: number): number => {
  const f = 6 + (2 * Math.PI - 6) * Math.exp(-((30.666 / u) ** 0.7528));
  return (ETA0 / (2 * Math.PI)) * Math.log(f / u + Math.sqrt(1 + 4 / (u * u)));
};

/** Hammerstad–Jensen static effective permittivity for zero thickness. */
const eeffHJ = (u: number, er: number): number => {
  const a = 1 + Math.log((u ** 4 + (u / 52) ** 2) / (u ** 4 + 0.432)) / 49 + Math.log(1 + (u / 18.1) ** 3) / 18.7;
  const b = 0.564 * ((er - 0.9) / (er + 3)) ** 0.053;
  return (er + 1) / 2 + ((er - 1) / 2) * (1 + 10 / u) ** (-a * b);
};

export interface MsStatic {
  z0: number;
  eeff: number;
  u1: number; // width corrected for thickness (air)
  ur: number; // width corrected for thickness (dielectric)
}

/** Hammerstad–Jensen (1980) analysis with their thickness correction. w, h, t in the same unit. */
export function analyseHJ(w: number, h: number, t: number, er: number): MsStatic {
  const u = w / h;
  const tn = t / h;
  let du1 = 0;
  if (tn > 0) {
    const coth = 1 / Math.tanh(Math.sqrt(6.517 * u));
    du1 = (tn / Math.PI) * Math.log(1 + (4 * Math.E) / (tn * coth * coth));
  }
  const dur = 0.5 * (1 + 1 / Math.cosh(Math.sqrt(er - 1))) * du1;
  const u1 = u + du1;
  const ur = u + dur;
  const ee = eeffHJ(ur, er);
  const z0 = z01(ur) / Math.sqrt(ee);
  const eeff = ee * (z01(u1) / z01(ur)) ** 2;
  return { z0, eeff, u1, ur };
}

/** Wheeler (1977) analysis for zero thickness, used as an independent cross-check. */
export function wheelerZ0(w: number, h: number, er: number): number {
  const k = ((14 + 8 / er) / 11) * ((4 * h) / w);
  const inner = 1 + ((4 * h) / w) * (k + Math.sqrt(k * k + ((1 + 1 / er) / 2) * Math.PI * Math.PI));
  return (ETA0 / (2 * Math.PI * Math.sqrt(2 * (1 + er)))) * Math.log(inner);
}

/** Kirschning–Jansen (1982) dispersion of ε_eff; fGHz in GHz, h in mm. */
export function eeffDispersion(eeff0: number, er: number, u: number, fGHz: number, hMm: number): number {
  const fn = fGHz * hMm;
  const p1 = 0.27488 + (0.6315 + 0.525 / (1 + 0.0157 * fn) ** 20) * u - 0.065683 * Math.exp(-8.7513 * u);
  const p2 = 0.33622 * (1 - Math.exp(-0.03442 * er));
  const p3 = 0.0363 * Math.exp(-4.6 * u) * (1 - Math.exp(-((fn / 38.7) ** 4.97)));
  const p4 = 1 + 2.751 * (1 - Math.exp(-((er / 15.916) ** 8)));
  const p = p1 * p2 * ((0.1844 + p3 * p4) * fn) ** 1.5763;
  return er - (er - eeff0) / (1 + p);
}

/** Skin depth (m) and surface resistance (Ω) of copper at f (Hz). */
export const skin = (fHz: number): { delta: number; rs: number } => ({
  delta: 1 / Math.sqrt(Math.PI * fHz * MU0 * SIGMA_CU),
  rs: Math.sqrt((Math.PI * fHz * MU0) / SIGMA_CU),
});

/**
 * Conductor loss in dB/m: Pucel, Massé & Hartwig closed form of Wheeler's incremental-inductance rule
 * (as given by Gupta et al.). w, h, t in metres.
 */
export function conductorLossDbPerM(w: number, h: number, t: number, z0: number, eeff: number, fHz: number): number {
  const { rs } = skin(fHz);
  const u = w / h;
  const small = u <= 1 / (2 * Math.PI);
  const we = w + ((1.25 * t) / Math.PI) * (1 + Math.log(small ? (4 * Math.PI * w) / t : (2 * h) / t));
  const ue = we / h;
  const B = small ? 2 * Math.PI * w : h;
  const A = 1 + (h / we) * (1 + (1 / Math.PI) * Math.log((2 * B) / t));
  if (u <= 1) return ((1.38 * A * rs) / (h * z0)) * ((32 - ue * ue) / (32 + ue * ue));
  return ((6.1e-5 * A * rs * z0 * eeff) / h) * (ue + (0.667 * ue) / (ue + 1.444));
}

/** Dielectric loss in dB/m (Pozar 3.198 with the dispersive ε_eff). */
export function dielectricLossDbPerM(er: number, eeff: number, tanD: number, fHz: number): number {
  if (er <= 1 || tanD === 0) return 0;
  const k0 = (2 * Math.PI * fHz) / C0;
  return ((k0 * er * (eeff - 1) * tanD) / (2 * Math.sqrt(eeff) * (er - 1))) * NP_TO_DB;
}

const U_MIN = 0.01;
const U_MAX = 100;

/** Width (same unit as h) giving target Z0, by Brent's method on the Hammerstad–Jensen analysis. */
export function synthWidth(target: number, h: number, t: number, er: number): number {
  const f = (lu: number) => analyseHJ(h * Math.exp(lu), h, t, er).z0 - target;
  const lo = Math.log(U_MIN);
  const hi = Math.log(U_MAX);
  const zmax = f(lo) + target;
  const zmin = f(hi) + target;
  if (target > zmax || target < zmin) throw new Error(`${fx(target, 1)} Ω cannot be made on this board: the reachable range for 0.01 ≤ W/h ≤ 100 is ${fx(zmin, 1)}–${fx(zmax, 1)} Ω.`);
  return h * Math.exp(brent(f, lo, hi, 1e-13));
}

export const microstripTool: ToolDef = {
  id: 'microstrip',
  title: 'Microstrip line calculator',
  category: 'lines',
  problem: 'How wide should a PCB trace be for 50 Ω on my board?',
  technique: 'Hammerstad–Jensen analysis, Kirschning–Jansen dispersion, Brent synthesis, Pucel/Wheeler conductor loss',
  keywords: ['microstrip', 'pcb', 'trace width', 'impedance', 'fr4', 'rogers', 'effective permittivity', 'dispersion', 'loss', 'controlled impedance'],
  fields: [
    { kind: 'number', key: 'z0', label: 'Target impedance', unit: 'Ω', min: 10, max: 150, step: 0.1, default: 50 },
    { kind: 'number', key: 'er', label: 'Relative permittivity εr', min: 1, max: 20, step: 0.01, default: 4.4 },
    { kind: 'number', key: 'h', label: 'Substrate height', unit: 'mm', min: 0.05, max: 10, step: 0.001, default: 1.6 },
    { kind: 'number', key: 't', label: 'Copper thickness', unit: 'µm', min: 1, max: 105, step: 1, default: 35 },
    { kind: 'number', key: 'freq', label: 'Frequency', unit: 'GHz', min: 0.001, max: 100, step: 0.001, default: 2.4 },
    { kind: 'number', key: 'tanD', label: 'Loss tangent tan δ', min: 0, max: 0.05, step: 0.0001, default: 0.02 },
  ],
  presets: [
    { name: 'FR-4, 1.6 mm, 1 oz copper', values: { z0: 50, er: 4.4, h: 1.6, t: 35, freq: 2.4, tanD: 0.02 } },
    { name: 'FR-4 4-layer, 0.2 mm prepreg to the plane', values: { z0: 50, er: 4.2, h: 0.2, t: 35, freq: 5, tanD: 0.02 } },
    { name: 'Rogers RO4003C, 0.508 mm (20 mil)', values: { z0: 50, er: 3.55, h: 0.508, t: 35, freq: 10, tanD: 0.0027 } },
    { name: 'Alumina 0.635 mm, thin film', values: { z0: 50, er: 9.8, h: 0.635, t: 5, freq: 20, tanD: 0.0001 } },
    { name: 'RT/duroid 5880, 0.787 mm, 100 Ω line', values: { z0: 100, er: 2.2, h: 0.787, t: 17, freq: 5.8, tanD: 0.0009 } },
  ],
  run(inp) {
    const r = emptyResult();
    const target = num(inp, 'z0');
    const er = num(inp, 'er');
    const hMm = num(inp, 'h');
    const tUm = num(inp, 't');
    const fGHz = num(inp, 'freq');
    const tanD = num(inp, 'tanD');
    const h = hMm / 1000;
    const t = tUm * 1e-6;
    const fHz = fGHz * 1e9;

    const w = synthWidth(target, h, t, er);
    const u = w / h;
    const st = analyseHJ(w, h, t, er);
    const eeffF = eeffDispersion(st.eeff, er, st.ur, fGHz, hMm);
    const lambdaG = C0 / (fHz * Math.sqrt(eeffF));
    const ac = conductorLossDbPerM(w, h, t, st.z0, st.eeff, fHz);
    const ad = dielectricLossDbPerM(er, eeffF, tanD, fHz);
    const total = ac + ad;
    const { delta, rs } = skin(fHz);
    const w0 = synthWidth(target, h, 0, er);
    const wh = wheelerZ0(w0, h, er);
    // First higher-order (TM0/TE1-like) mode limits for a practical guide.
    const fTE1 = C0 / (Math.sqrt(er) * (2 * w + 0.8 * h)) / 1e9;
    const fTM0 = er > 1 ? (C0 * Math.atan(er)) / (Math.SQRT2 * Math.PI * h * Math.sqrt(er - 1)) / 1e9 : Infinity;
    const rough = 1 + (2 / Math.PI) * Math.atan(1.4 * (1e-6 / delta) ** 2);

    r.metrics.push(
      metric('Trace width', w * 1000, 'mm', `W/h = ${fx(u, 3)} (${fx((w * 1000) / 0.0254, 1)} mil)`, 3),
      metric('Effective permittivity', eeffF, 'ε_eff', `${fx(st.eeff, 3)} static`, 3),
      metric('Quarter wave', (lambdaG * 1000) / 4, 'mm', `λg = ${fx(lambdaG * 1000, 2)} mm`, 2),
      metric('Loss', total, 'dB/m', `${fx(ac, 3)} copper + ${fx(ad, 3)} dielectric`, 3),
      metric('Phase velocity', 1 / Math.sqrt(eeffF), 'c', '', 3),
    );
    r.steps.push(
      `Synthesis: solved Z0(W) = ${fx(target, 2)} Ω for W by Brent's method on ln(W/h) between 0.01 and 100, giving W = ${fx(w * 1000, 4)} mm (W/h = ${fx(u, 4)}).`,
      `Thickness correction (Hammerstad–Jensen): t/h = ${fx(t / h, 4)}, Δu₁ = ${fx(st.u1 - u, 4)}, Δu_r = ${fx(st.ur - u, 4)}, so u₁ = ${fx(st.u1, 4)} and u_r = ${fx(st.ur, 4)}.`,
      `Air line Z01(u_r) = (η0/2π) ln[f(u)/u + √(1 + 4/u²)] = ${fx(z01(st.ur), 3)} Ω; ε_eff(u_r) = ${fx(eeffHJ(st.ur, er), 4)}; Z0 = Z01(u_r)/√ε_eff = ${fx(st.z0, 4)} Ω; ε_eff with thickness = ${fx(st.eeff, 4)}.`,
      `Cross-check, zero thickness: Hammerstad–Jensen needs W = ${fx(w0 * 1000, 4)} mm for ${fx(target, 1)} Ω; Wheeler's 1977 formula gives ${fx(wh, 3)} Ω for that width (${fx((100 * (wh - target)) / target, 2)} %).`,
      `Dispersion (Kirschning–Jansen) at f·h = ${fx(fGHz * hMm, 3)} GHz·mm: ε_eff rises from ${fx(st.eeff, 4)} to ${fx(eeffF, 4)}; λg = c/(f√ε_eff) = ${fx(lambdaG * 1000, 3)} mm, λg/4 = ${fx((lambdaG * 1000) / 4, 3)} mm.`,
      `Copper (σ = 5.8×10⁷ S/m): skin depth δ = ${fx(delta * 1e6, 3)} µm, R_s = ${fx(rs * 1000, 3)} mΩ; Pucel/Wheeler conductor loss α_c = ${fx(ac, 4)} dB/m. Dielectric loss α_d = k0 εr(ε_eff − 1) tan δ/(2√ε_eff (εr − 1)) = ${fx(ad, 4)} dB/m.`,
      `Total ${fx(total, 3)} dB/m = ${fx(total / 39.37, 4)} dB/inch. With 1 µm rms copper roughness (typical ED foil) the Hammerstad factor 1 + (2/π) tan⁻¹(1.4 (Δ/δ)²) = ${fx(rough, 3)} would raise the copper loss to ${fx(ac * rough, 3)} dB/m.`,
    );

    // Z0 vs width
    const ws = logspace(Math.max(U_MIN, u / 20), Math.min(U_MAX, u * 20), 160).map((uu) => uu * h);
    r.charts.push({
      kind: 'xy',
      title: 'Impedance vs trace width',
      xLabel: 'Width (mm)',
      yLabel: 'Z0 (Ω)',
      xLog: true,
      series: [
        { name: `t = ${tUm} µm`, x: ws.map((x) => x * 1000), y: ws.map((x) => analyseHJ(x, h, t, er).z0), tone: 0 },
        { name: 'zero thickness', x: ws.map((x) => x * 1000), y: ws.map((x) => analyseHJ(x, h, 0, er).z0), style: 'dash', tone: 1 },
      ],
      markers: [{ x: w * 1000, label: `${fx(w * 1000, 3)} mm` }],
      hlines: [{ y: target, label: `${target} Ω` }],
    });
    const fmax = Math.min(100, Math.max(2 * fGHz, 1));
    const fs = linspace(fmax / 200, fmax, 200);
    r.charts.push({
      kind: 'xy',
      title: 'Effective permittivity vs frequency',
      xLabel: 'Frequency (GHz)',
      yLabel: 'ε_eff',
      series: [{ name: 'Kirschning–Jansen', x: fs, y: fs.map((f) => eeffDispersion(st.eeff, er, st.ur, f, hMm)), tone: 0 }],
      hlines: [{ y: er, label: 'εr' }],
      markers: [{ x: fGHz, label: `${fx(fGHz, 2)} GHz` }],
    });
    const lossF = fs.map((f) => {
      const ee = eeffDispersion(st.eeff, er, st.ur, f, hMm);
      return [conductorLossDbPerM(w, h, t, st.z0, st.eeff, f * 1e9), dielectricLossDbPerM(er, ee, tanD, f * 1e9)] as const;
    });
    r.charts.push({
      kind: 'xy',
      title: 'Loss vs frequency',
      xLabel: 'Frequency (GHz)',
      yLabel: 'Loss (dB/m)',
      series: [
        { name: 'copper', x: fs, y: lossF.map((l) => l[0]), tone: 0 },
        { name: 'dielectric', x: fs, y: lossF.map((l) => l[1]), tone: 1 },
        { name: 'total', x: fs, y: lossF.map((l) => l[0] + l[1]), tone: 2, style: 'dash' },
      ],
      markers: [{ x: fGHz, label: `${fx(fGHz, 2)} GHz` }],
    });
    r.tables.push({
      title: 'Common impedances on this board',
      columns: ['Z0 (Ω)', 'Width (mm)', 'W/h', 'ε_eff (static)', 'λg/4 at f (mm)'],
      rows: [25, 35, 50, 70.7, 75, 100]
        .filter((z) => {
          try {
            synthWidth(z, h, t, er);
            return true;
          } catch {
            return false;
          }
        })
        .map((z) => {
          const ww = synthWidth(z, h, t, er);
          const s = analyseHJ(ww, h, t, er);
          const ee = eeffDispersion(s.eeff, er, s.ur, fGHz, hMm);
          return [z, fx(ww * 1000, 3), fx(ww / h, 3), fx(s.eeff, 3), fx((C0 / (fHz * Math.sqrt(ee))) * 250, 2)];
        }),
    });

    if (u < 0.1 || u > 20) r.warnings.push(`W/h = ${fx(u, 3)} is at the edge of the formulas' accuracy (best for 0.1 ≤ W/h ≤ 20).`);
    if (w < 75e-6) r.warnings.push(`A ${fx(w * 1e6, 0)} µm trace is below what most PCB fabs can etch reliably (≈ 75–100 µm).`);
    if (t / h > 0.2) r.warnings.push('Copper is thick compared with the substrate; the thickness correction is outside its validated range.');
    if (fGHz * hMm > 25) r.warnings.push(`f·h = ${fx(fGHz * hMm, 1)} GHz·mm exceeds the Kirschning–Jansen range (25 GHz·mm).`);
    if (fGHz > Math.min(fTE1, fTM0)) r.warnings.push(`Above about ${fx(Math.min(fTE1, fTM0), 1)} GHz this line can carry higher-order or surface-wave modes; use a thinner substrate.`);
    if (delta > t) r.warnings.push(`The copper (${tUm} µm) is thinner than the skin depth (${fx(delta * 1e6, 2)} µm), so the skin-effect loss formula underestimates the loss.`);
    r.warnings.push('εr and tan δ of FR-4 vary between makers and with frequency; take values from your laminate datasheet at the working frequency.');

    r.outputs = { widthMm: w * 1000, eeff: eeffF, lossDbPerM: total, z0: st.z0, quarterWaveMm: (lambdaG * 1000) / 4, freqMHz: fGHz * 1000 };
    r.data = { widthM: w, u, static: st, eeffAtF: eeffF, lambdaGM: lambdaG, conductorDbPerM: ac, dielectricDbPerM: ad, skinDepthM: delta, rsOhm: rs, wheelerCheck: { width0: w0, z0: wh } };
    return r;
  },
  method: [
    'Hammerstad and Jensen (1980) fitted closed forms to accurate numerical solutions of the quasi-static microstrip: with u = W/h, the air-filled impedance is Z01(u) = (η0/2π) ln[f(u)/u + √(1 + 4/u²)] with f(u) = 6 + (2π − 6) e^{−(30.666/u)^0.7528}, and ε_eff = (εr + 1)/2 + (εr − 1)/2 · (1 + 10/u)^{−ab}. Finite copper thickness is handled by widening the strip (Δu₁ in air, Δu_r in the dielectric). Quoted accuracy is better than 0.2 % for 0.01 ≤ u ≤ 100.',
    'At higher frequency more of the field moves into the substrate, so ε_eff rises toward εr. The Kirschning–Jansen (1982) model gives ε_eff(f) = εr − (εr − ε_eff(0))/(1 + P(f)), with P a fitted function of f·h, u and εr, accurate to about 0.6 % up to f·h = 25 GHz·mm.',
    'Synthesis inverts the analysis: Z0 falls steadily as the trace widens, so Brent\'s method on ln(W/h) finds the width for the target impedance to machine precision. Wheeler\'s independent 1977 formula is shown as a cross-check.',
    'Conductor loss uses the Pucel–Massé–Hartwig closed form of Wheeler\'s incremental-inductance rule with copper\'s surface resistance R_s = √(πfμ0/σ); dielectric loss is α_d = k0 εr (ε_eff − 1) tan δ / (2√ε_eff (εr − 1)). Both assume smooth copper; real foil roughness can add 10–100 % to the copper loss at microwave frequencies.',
  ],
  limits: [
    'Quasi-TEM model of a single trace over an infinite ground plane: no solder mask, no nearby copper pour, no coupling to other traces.',
    'Impedance dispersion is not modelled (only ε_eff); above a few GHz on thick boards Z0 rises by a few percent.',
    'Copper is smooth and thicker than the skin depth; plating, roughness and surface finish (ENIG nickel) add loss.',
  ],
  references: [
    'E. Hammerstad, Ø. Jensen, "Accurate models for microstrip computer-aided design", IEEE MTT-S Int. Microwave Symp. Digest, 1980, pp. 407–409.',
    'M. Kirschning, R. H. Jansen, "Accurate model for effective dielectric constant of microstrip with validity up to millimetre-wave frequencies", Electronics Letters 18(6), 1982, pp. 272–273.',
    'H. A. Wheeler, "Transmission-line properties of a strip on a dielectric sheet on a plane", IEEE Trans. MTT-25(8), 1977, pp. 631–647.',
    'K. C. Gupta, R. Garg, I. Bahl, P. Bhartia, Microstrip Lines and Slotlines, 2nd ed., Artech House 1996, ch. 2 (Pucel conductor-loss formulas).',
    'D. M. Pozar, Microwave Engineering, 4th ed., Wiley 2012, §3.8 (microstrip and its losses).',
  ],
  chains: [
    { to: 'stub', label: 'Design a stub match on this board', map: (o) => ({ freq: Math.max(1, o.freqMHz!), z0: Number(Math.min(300, Math.max(10, o.z0!)).toFixed(2)) }) },
  ],
};
