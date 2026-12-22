// Tool: lossy transmission line and cable loss.
import { abs, add, c, exp, gamma, mul, scale, vswr, type Complex } from '../core/complex.js';
import { lineZin, zfmt } from '../core/linekit.js';
import { num, str } from '../core/validate.js';
import { fx, linspace, logspace, metric } from './common.js';
import { emptyResult, type ToolDef } from './types.js';

const C0 = 299792458;
const NP_TO_DB = 20 / Math.LN10; // 8.686

export interface Cable {
  id: string;
  label: string;
  z0: number;
  vf: number;
  /** Two typical datasheet points: [MHz, dB per 100 m]. */
  pts: [[number, number], [number, number]];
}

/** Typical catalogue values (manufacturer datasheets, rounded). Real cables vary by maker and age. */
export const CABLES: Cable[] = [
  { id: 'rg58', label: 'RG-58 (50 Ω, solid PE)', z0: 50, vf: 0.66, pts: [[10, 4.6], [1000, 60]] },
  { id: 'rg8x', label: 'RG-8X (50 Ω, foam)', z0: 50, vf: 0.82, pts: [[10, 3.3], [1000, 39]] },
  { id: 'rg213', label: 'RG-213 (50 Ω, solid PE)', z0: 50, vf: 0.66, pts: [[10, 2.0], [1000, 26.5]] },
  { id: 'lmr400', label: 'LMR-400 (50 Ω, low loss)', z0: 50, vf: 0.85, pts: [[30, 2.2], [1000, 13.3]] },
  { id: 'lmr600', label: 'LMR-600 (50 Ω, low loss)', z0: 50, vf: 0.87, pts: [[30, 1.4], [1000, 8.7]] },
  { id: 'aircell7', label: 'Aircell 7 (50 Ω, air-spaced)', z0: 50, vf: 0.83, pts: [[10, 1.9], [1000, 22.5]] },
  { id: 'rg6', label: 'RG-6 (75 Ω, foam)', z0: 75, vf: 0.83, pts: [[50, 4.6], [1000, 21.3]] },
  { id: 'ladder450', label: '450 Ω ladder line (dry)', z0: 450, vf: 0.91, pts: [[10, 0.5], [100, 2.3]] },
  { id: 'ideal', label: 'Ideal lossless 50 Ω (VF 1)', z0: 50, vf: 1, pts: [[10, 0], [1000, 0]] },
];

/** Fit α(f) = k1 √f + k2 f (dB/100 m, f in MHz) through the two catalogue points; both terms kept ≥ 0. */
export function cableFit(cb: Cable): { k1: number; k2: number } {
  const [[f1, a1], [f2, a2]] = cb.pts;
  const det = Math.sqrt(f1) * f2 - Math.sqrt(f2) * f1;
  let k1 = (a1 * f2 - a2 * f1) / det;
  let k2 = (Math.sqrt(f1) * a2 - Math.sqrt(f2) * a1) / det;
  if (k2 < 0) {
    k2 = 0;
    k1 = a2 / Math.sqrt(f2);
  }
  if (k1 < 0) {
    k1 = 0;
    k2 = a2 / f2;
  }
  return { k1, k2 };
}

export const cableById = (id: string): Cable => CABLES.find((cb) => cb.id === id) ?? CABLES[0]!;

/** Matched loss in dB per metre at fMHz. */
export function matchedDbPerM(cb: Cable, fMHz: number): number {
  const { k1, k2 } = cableFit(cb);
  return (k1 * Math.sqrt(fMHz) + k2 * fMHz) / 100;
}

/** Total line loss (dB) with a mismatched load: 10 log[(A² − |Γ|²)/(A(1 − |Γ|²))], A = 10^(ML/10). */
export function totalLossDb(matchedDb: number, gl: number): number {
  const g2 = gl * gl;
  if (g2 >= 1) return Infinity;
  // Written in logs so huge A (long lossy lines) does not overflow.
  const lnA = (matchedDb / 10) * Math.LN10;
  const num1 = 2 * lnA + Math.log1p(-g2 * Math.exp(-2 * lnA));
  return (10 / Math.LN10) * (num1 - lnA - Math.log1p(-g2));
}

export interface LineSolution {
  zin: Complex;
  gl: Complex; // Γ at the load
  gin: Complex; // Γ at the input
  alpha: number; // Np/m
  beta: number; // rad/m
  lambda: number; // m in cable
  matchedDb: number;
  totalDb: number;
}

export function solveLine(cb: Cable, fMHz: number, zl: Complex, len: number): LineSolution {
  const dbPerM = matchedDbPerM(cb, fMHz);
  const alpha = dbPerM / NP_TO_DB;
  const lambda = (C0 * cb.vf) / (fMHz * 1e6);
  const beta = (2 * Math.PI) / lambda;
  const zin = lineZin(cb.z0, zl, c(alpha * len, beta * len));
  const gl = gamma(zl, cb.z0);
  const gin = gamma(zin, cb.z0);
  const matchedDb = dbPerM * len;
  return { zin, gl, gin, alpha, beta, lambda, matchedDb, totalDb: totalLossDb(matchedDb, abs(gl)) };
}

export const tlineTool: ToolDef = {
  id: 'tline',
  title: 'Transmission line & cable loss',
  category: 'lines',
  problem: 'What does the radio actually see at the end of this cable, and how much power is lost?',
  technique: 'Lossy telegrapher line Z_in = Z0 (Z_L + Z0 tanh γl)/(Z0 + Z_L tanh γl), fitted cable loss, mismatch loss',
  keywords: ['coax', 'cable', 'feedline', 'swr', 'loss', 'rg58', 'rg213', 'lmr400', 'ladder line', 'standing wave', 'impedance transformation'],
  fields: [
    { kind: 'number', key: 'freq', label: 'Frequency', unit: 'MHz', min: 0.1, max: 3000, step: 0.01, default: 145 },
    { kind: 'number', key: 'zr', label: 'Load resistance', unit: 'Ω', min: 0.1, max: 5000, step: 0.1, default: 25 },
    { kind: 'number', key: 'zx', label: 'Load reactance', unit: 'Ω', min: -5000, max: 5000, step: 0.1, default: 15 },
    {
      kind: 'select',
      key: 'cable',
      label: 'Cable',
      options: CABLES.map((cb) => ({ value: cb.id, label: cb.label })),
      default: 'rg58',
    },
    { kind: 'number', key: 'len', label: 'Length', unit: 'm', min: 0.01, max: 500, step: 0.01, default: 20 },
    { kind: 'number', key: 'power', label: 'Power into the cable', unit: 'W', min: 0.001, max: 10000, step: 0.1, default: 50 },
  ],
  presets: [
    { name: '2 m mobile whip on 20 m of RG-58', values: { freq: 145, zr: 25, zx: 15, cable: 'rg58', len: 20, power: 50 } },
    { name: 'HF dipole, 30 m of RG-213 on 40 m', values: { freq: 7.1, zr: 62, zx: -40, cable: 'rg213', len: 30, power: 100 } },
    { name: 'Off-centre doublet on 450 Ω ladder line, 80 m', values: { freq: 3.6, zr: 1800, zx: 900, cable: 'ladder450', len: 25, power: 100 } },
    { name: '70 cm repeater, 40 m of LMR-400 to a matched antenna', values: { freq: 435, zr: 50, zx: 0, cable: 'lmr400', len: 40, power: 25 } },
    { name: 'Lossless quarter-wave transformer check (100 Ω at 100 MHz)', values: { freq: 100, zr: 100, zx: 0, cable: 'ideal', len: 0.7494811, power: 1 } },
  ],
  run(inp) {
    const r = emptyResult();
    const fMHz = num(inp, 'freq');
    const zl = c(num(inp, 'zr'), num(inp, 'zx'));
    const cb = cableById(str(inp, 'cable'));
    const len = num(inp, 'len');
    const pin = num(inp, 'power');
    const s = solveLine(cb, fMHz, zl, len);
    const z0 = cb.z0;
    const gL = abs(s.gl);
    const gIn = abs(s.gin);
    const swrL = vswr(s.gl);
    const swrIn = vswr(s.gin);
    const lossRatio = 10 ** (s.totalDb / 10);
    const pload = Number.isFinite(lossRatio) ? pin / lossRatio : 0;
    const mismatchExtra = s.totalDb - s.matchedDb;
    const turns = len / s.lambda; // electrical length in wavelengths
    const { k1, k2 } = cableFit(cb);

    // Forward-wave amplitude from the input power: P_in = |V+|²/(2 Z0) (A − |Γ_L|²/A), A = e^{2αl}.
    // Work relative to the load end to avoid overflow: V(d) = V+ (e^{γd} + Γ_L e^{−γd}).
    const twoAl = 2 * s.alpha * len;
    const lnVp2 = Math.log(2 * z0 * pin) - twoAl - Math.log1p(-gL * gL * Math.exp(-2 * twoAl));
    const vpk = Math.exp(0.5 * lnVp2); // |V+| (peak)
    const vAt = (d: number): number => {
      const g = c(s.alpha * d, s.beta * d);
      const v = add(exp(g), mul(s.gl, exp(scale(g, -1))));
      return (vpk * abs(v)) / Math.SQRT2; // RMS
    };

    r.metrics.push(
      metric('Impedance at the radio', zfmt(s.zin, 1), 'Ω'),
      metric(`SWR at the radio (${z0} Ω)`, swrIn, '', swrIn < 1.5 ? 'radio is happy' : swrIn < 2.5 ? 'most rigs tolerate this' : 'needs a tuner or a match', 2),
      metric('SWR at the load', swrL, '', '', 2),
      metric('Total cable loss', s.totalDb, 'dB', `matched ${fx(s.matchedDb, 2)} dB + ${fx(mismatchExtra, 2)} dB from SWR`),
      metric('Power reaching the load', pload, 'W', `${fx(100 / lossRatio, 1)} % of ${fx(pin, 1)} W`, pload < 1 ? 4 : 1),
      metric('Electrical length', turns, 'λ', `${fx(((s.beta * len * 180) / Math.PI) % 360, 1)}° mod 360°`, 3),
    );
    r.steps.push(
      `Cable: ${cb.label}, Z0 = ${z0} Ω, velocity factor ${cb.vf}. Wavelength in the cable λ = VF·c/f = ${fx(cb.vf, 2)} × ${fx(C0, 0)} / ${fx(fMHz * 1e6, 0)} = ${fx(s.lambda, 4)} m, so β = 2π/λ = ${fx(s.beta, 4)} rad/m.`,
      `Loss model α(f) = k1√f + k2 f with k1 = ${fx(k1, 4)}, k2 = ${fx(k2, 5)} (dB/100 m, f in MHz): at ${fx(fMHz, 2)} MHz that is ${fx(matchedDbPerM(cb, fMHz) * 100, 2)} dB/100 m, α = ${fx(s.alpha, 6)} Np/m.`,
      `Over ${fx(len, 2)} m: γl = αl + jβl = ${fx(s.alpha * len, 4)} + j${fx(s.beta * len, 3)} rad (${fx(turns, 3)} λ). Matched loss = ${fx(s.matchedDb, 3)} dB.`,
      `Load Γ_L = (Z_L − Z0)/(Z_L + Z0) = (${zfmt(zl)} − ${z0})/(${zfmt(zl)} + ${z0}) = ${zfmt(s.gl, 4).replace(' j', ' j')}, |Γ_L| = ${fx(gL, 4)}, SWR ${fx(swrL, 2)}.`,
      `Z_in = Z0 (Z_L + Z0 tanh γl)/(Z0 + Z_L tanh γl) = ${zfmt(s.zin, 2)} Ω; Γ_in = Γ_L e^{−2γl} has |Γ_in| = ${fx(gIn, 4)} (= ${fx(gL, 4)} × e^{−2αl} = ${fx(gL * Math.exp(-twoAl), 4)}), SWR ${fx(swrIn, 2)}.`,
      `Total loss = 10 log[(A² − |Γ_L|²)/(A(1 − |Γ_L|²))] with A = 10^(${fx(s.matchedDb, 3)}/10) = ${fx(10 ** (s.matchedDb / 10), 4)}: ${fx(s.totalDb, 3)} dB, so ${fx(pload, 3)} W of ${fx(pin, 2)} W reaches the load.`,
      `Peak RMS voltage on the line ${fx(Math.max(vAt(0), vAt(len)), 1)} V or more near voltage maxima (envelope below); check it against the cable's voltage rating at high power.`,
    );

    // --- Smith chart: Γ(d) = Γ_L e^{−2γd} from load to input.
    const curves: { name: string; re: number[]; im: number[]; tone?: number }[] = [];
    const halfTurns = 2 * turns; // Γ rotates once per λ/2
    if (halfTurns <= 60) {
      const n = Math.max(80, Math.ceil(halfTurns * 64));
      const re: number[] = [];
      const im: number[] = [];
      for (let i = 0; i <= n; i++) {
        const d = (len * i) / n;
        const g = mul(s.gl, exp(c(-2 * s.alpha * d, -2 * s.beta * d)));
        re.push(g.re);
        im.push(g.im);
      }
      curves.push({ name: 'along the line (load → radio)', re, im, tone: 2 });
    } else {
      for (const [name, m, tone] of [['|Γ| at the load', gL, 2], ['|Γ| at the radio', gIn, 3]] as const) {
        const th = linspace(0, 2 * Math.PI, 121);
        curves.push({ name, re: th.map((t) => m * Math.cos(t)), im: th.map((t) => m * Math.sin(t)), tone });
      }
      r.warnings.push(`The line is ${fx(turns, 0)} wavelengths long, so the Smith chart shows the start and end circles instead of every turn of the spiral.`);
    }
    r.charts.push({
      kind: 'smith',
      title: `Reflection along the cable (Z0 = ${z0} Ω)`,
      z0,
      curves,
      points: [
        { name: 'load', re: s.gl.re, im: s.gl.im, tone: 0 },
        { name: 'radio end', re: s.gin.re, im: s.gin.im, tone: 1 },
      ],
    });

    // --- Standing wave.
    const resolvable = turns <= 50;
    const span = resolvable ? len : Math.min(len, 10 * s.lambda);
    const nsw = Math.min(2000, Math.max(200, Math.ceil((span / s.lambda) * 40)));
    const xs = linspace(0, span, nsw);
    const envX = linspace(0, span, 120);
    const envMax = envX.map((d) => (vpk / Math.SQRT2) * (Math.exp(s.alpha * d) + gL * Math.exp(-s.alpha * d)));
    const envMin = envX.map((d) => (vpk / Math.SQRT2) * Math.abs(Math.exp(s.alpha * d) - gL * Math.exp(-s.alpha * d)));
    r.charts.push({
      kind: 'xy',
      title: resolvable ? 'Voltage standing wave along the cable' : 'Voltage standing wave, last 10 λ before the load',
      xLabel: 'Distance from the load (m)',
      yLabel: '|V| RMS (V)',
      series: [
        { name: '|V(d)|', x: xs, y: xs.map(vAt), tone: 0 },
        { name: 'envelope max', x: envX, y: envMax, style: 'dash', tone: 1 },
        { name: 'envelope min', x: envX, y: envMin, style: 'dash', tone: 1 },
      ],
    });

    // --- Loss vs frequency (load impedance held constant).
    const fs = logspace(Math.max(0.1, fMHz / 10), Math.min(10000, fMHz * 10), 120);
    const matched = fs.map((f) => matchedDbPerM(cb, f) * len);
    const total = fs.map((f, i) => Math.min(200, totalLossDb(matched[i]!, gL)));
    r.charts.push({
      kind: 'xy',
      title: `Loss of ${fx(len, 1)} m of ${cb.label.split(' (')[0]} vs frequency`,
      xLabel: 'Frequency (MHz)',
      yLabel: 'Loss (dB)',
      xLog: true,
      series: [
        { name: 'matched', x: fs, y: matched.map((v) => Math.min(200, v)), tone: 0 },
        { name: `with this load (SWR ${fx(swrL, 1)}, held constant)`, x: fs, y: total, style: 'dash', tone: 1 },
      ],
      markers: [{ x: fMHz, label: `${fx(fMHz, 2)} MHz` }],
    });

    r.tables.push({
      title: 'Cable catalogue at this frequency and length (same load)',
      columns: ['Cable', 'Z0 (Ω)', 'VF', 'dB/100 m', 'Matched loss (dB)', 'Total loss (dB)', 'SWR at radio'],
      rows: CABLES.map((k) => {
        const q = solveLine(k, fMHz, zl, len);
        return [k.label, k.z0, k.vf, fx(matchedDbPerM(k, fMHz) * 100, 2), fx(q.matchedDb, 2), fx(q.totalDb, 2), fx(vswr(q.gin), 2)];
      }),
    });

    if (fMHz > 1000 && cb.id === 'ladder450') r.warnings.push('Ladder line above 1 GHz radiates and couples to nearby objects; the loss figure is an extrapolation.');
    if (fMHz < Math.min(cb.pts[0][0], 1) || fMHz > cb.pts[1][0] * 3) r.warnings.push('Frequency is well outside the two datasheet points the loss model was fitted to; treat the loss as an estimate.');
    if (swrL > 10) r.warnings.push(`SWR ${fx(swrL, 1)} at the load: high mismatch loss and high line voltages. Match at the antenna if you can.`);
    if (s.totalDb > 20) r.warnings.push(`More than 20 dB of loss: the radio sees roughly ${z0} Ω whatever the antenna does, which hides the problem rather than solving it.`);
    r.warnings.push('Z0 is taken as real; at HF a lossy cable\'s Z0 has a small reactive part that this model ignores.');

    r.outputs = { freqMHz: fMHz, zinRe: s.zin.re, zinIm: s.zin.im, lossDb: s.totalDb, swrIn, swrLoad: swrL };
    r.data = {
      cable: cb,
      fit: { k1, k2 },
      zin: s.zin,
      gammaLoad: s.gl,
      gammaIn: s.gin,
      alphaNpPerM: s.alpha,
      betaRadPerM: s.beta,
      matchedDb: s.matchedDb,
      totalDb: s.totalDb,
      powerLoadW: pload,
      lossVsFreq: fs.map((f, i) => ({ fMHz: f, matchedDb: matched[i], totalDb: total[i] })),
    };
    return r;
  },
  method: [
    'A transmission line is described by the telegrapher equations. Its propagation constant is γ = α + jβ, where β = 2πf/(VF·c) sets how fast the phase turns and α (nepers per metre) sets the loss. Looking into a line of length l terminated in Z_L, the impedance is Z_in = Z0 (Z_L + Z0 tanh γl)/(Z0 + Z_L tanh γl). tanh is evaluated in a form that stays finite for very long, very lossy lines, where Z_in tends to Z0.',
    'Cable loss grows with frequency because of skin effect in the conductors (∝ √f) and dielectric loss (∝ f). Each catalogue cable is described by two typical datasheet points, and the model α(f) = k1√f + k2 f is fitted through them. 1 Np = 8.686 dB.',
    'The reflection coefficient at the load is Γ_L = (Z_L − Z0)/(Z_L + Z0). Moving toward the radio it becomes Γ(d) = Γ_L e^{−2γd}: a spiral on the Smith chart that shrinks by e^{−2αd}. That is why a lossy cable makes the SWR at the radio look better than it is at the antenna. Power entering the line is P_in = |V⁺|²/(2Z0)(A − |Γ_L|²/A), with A = e^{2αl}, while the load gets |V⁺|²/(2Z0)(1 − |Γ_L|²). Their ratio is the standard total-loss formula 10 log[(A² − |Γ_L|²)/(A(1 − |Γ_L|²))].',
    'The voltage along the line is V(d) = V⁺(e^{γd} + Γ_L e^{−γd}), with V⁺ set by the power you put in. Its envelope runs between V⁺(e^{αd} ± |Γ_L| e^{−αd}).',
  ],
  limits: [
    'Cable figures are typical values from manufacturer datasheets. Real cable varies with maker, age and water ingress; old RG-58 can be much worse.',
    'Z0 is real and the load impedance is held constant when the loss is plotted against frequency.',
    'Power handling, connector loss and common-mode current on the shield are not modelled.',
  ],
  references: [
    'D. M. Pozar, Microwave Engineering, 4th ed., Wiley 2012, §2.3 (the terminated lossless line) and §2.7 (lossy lines).',
    'The ARRL Antenna Book, 24th ed., ARRL 2019, ch. 23 "Transmission Lines" (matched-loss tables and the total-loss formula with SWR).',
    'Manufacturer cable datasheets (Belden, Times Microwave LMR series, SSB Aircell) for the typical attenuation points.',
  ],
  chains: [
    {
      to: 'lmatch',
      label: 'Design a match for what the radio sees',
      map: (o) => ({
        freq: Math.min(6000, o.freqMHz!),
        zr: Number(Math.min(5000, Math.max(0.5, o.zinRe!)).toFixed(2)),
        zx: Number(Math.min(5000, Math.max(-5000, o.zinIm!)).toFixed(2)),
      }),
    },
  ],
};

