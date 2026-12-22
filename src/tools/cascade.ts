// Tool: receiver chain calculator.
//
// Friis noise cascade, gain cascade and third-order intercept cascade with a
// per-stage breakdown, then sensitivity and spurious-free dynamic range. As an
// independent check, a two-tone signal is pushed sample by sample through
// each stage modelled as a cubic polynomial y = a1·x − a3·x³, and the IM3 tone
// is read off with a single-bin DFT at two input levels.
import { num, tab } from '../core/validate.js';
import { fx, linspace, metric } from './common.js';
import { emptyResult, type ToolDef } from './types.js';

const T0 = 290;
const KT0 = -174 + 10 * Math.log10(T0 / 290); // dBm/Hz (≈ −173.98)
const dbm2mw = (d: number): number => 10 ** (d / 10);
const mw2dbm = (p: number): number => 10 * Math.log10(p);

export interface Stage {
  gain: number; // dB
  nf: number; // dB
  oip3: number; // dBm
}

export interface CascadeResult {
  gainDb: number;
  nfDb: number;
  iip3Dbm: number;
  oip3Dbm: number;
  /** Noise factor added by each stage referred to the input, (F_i − 1)/G_before. */
  noiseContrib: number[];
  /** Fraction of 1/IIP3 contributed by each stage. */
  ip3Share: number[];
  /** Cumulative values after each stage (index i = after stage i). */
  cumGainDb: number[];
  cumNfDb: number[];
  cumIip3Dbm: number[];
}

export function cascade(stages: Stage[]): CascadeResult {
  let gLin = 1;
  let F = 1;
  let invIp3 = 0; // 1/mW
  const noiseContrib: number[] = [];
  const terms: number[] = [];
  const cumGainDb: number[] = [];
  const cumNfDb: number[] = [];
  const cumIip3Dbm: number[] = [];
  for (const s of stages) {
    const Fi = dbm2mw(s.nf);
    const add = (Fi - 1) / gLin;
    noiseContrib.push(add);
    F += add;
    const iip3 = dbm2mw(s.oip3 - s.gain);
    const t = gLin / iip3;
    terms.push(t);
    invIp3 += t;
    gLin *= dbm2mw(s.gain);
    cumGainDb.push(mw2dbm(gLin));
    cumNfDb.push(mw2dbm(F));
    cumIip3Dbm.push(-mw2dbm(invIp3));
  }
  const iip3Dbm = -mw2dbm(invIp3);
  const gainDb = mw2dbm(gLin);
  return { gainDb, nfDb: mw2dbm(F), iip3Dbm, oip3Dbm: iip3Dbm + gainDb, noiseContrib, ip3Share: terms.map((t) => t / invIp3), cumGainDb, cumNfDb, cumIip3Dbm };
}

export const mdsDbm = (nfDb: number, bwHz: number): number => KT0 + 10 * Math.log10(bwHz) + nfDb;
export const sfdrDb = (iip3Dbm: number, mds: number): number => (2 / 3) * (iip3Dbm - mds);

/**
 * Two-tone time-domain check. Signals are amplitudes in √mW (1 Ω-like units), so a tone of amplitude A has power A²/2 mW.
 * Each stage is y = a1·x − a3·x³ with a1 = √G and a3 = 2·a1/(3·IIP3) — the cubic that has exactly the stage's gain and
 * intercept. Returns output powers (dBm) of one fundamental and the lower IM3 product.
 */
export function twoTone(stages: Stage[], pinDbm: number): { fund: number; im3: number } {
  const N = 1024;
  const k1 = 40;
  const k2 = 41;
  const kim = 2 * k1 - k2;
  const A = Math.sqrt(2 * dbm2mw(pinDbm));
  const coef = stages.map((s) => {
    const a1 = Math.sqrt(dbm2mw(s.gain));
    return { a1, a3: (2 * a1) / (3 * dbm2mw(s.oip3 - s.gain)) };
  });
  let cf = 0, sf = 0, ci = 0, si = 0;
  for (let t = 0; t < N; t++) {
    let x = A * Math.cos((2 * Math.PI * k1 * t) / N) + A * Math.cos((2 * Math.PI * k2 * t) / N);
    for (const c of coef) x = c.a1 * x - c.a3 * x * x * x;
    cf += x * Math.cos((2 * Math.PI * k1 * t) / N);
    sf += x * Math.sin((2 * Math.PI * k1 * t) / N);
    ci += x * Math.cos((2 * Math.PI * kim * t) / N);
    si += x * Math.sin((2 * Math.PI * kim * t) / N);
  }
  const amp = (c: number, s: number): number => (2 / N) * Math.hypot(c, s);
  const p = (a: number): number => mw2dbm((a * a) / 2);
  return { fund: p(amp(cf, sf)), im3: p(amp(ci, si)) };
}

const STAGE_COLUMNS = [
  { key: 'gain', label: 'Gain', unit: 'dB', min: -40, max: 60, step: 0.1 },
  { key: 'nf', label: 'Noise figure', unit: 'dB', min: 0, max: 40, step: 0.01 },
  { key: 'oip3', label: 'Output IP3', unit: 'dBm', min: -30, max: 60, step: 0.1 },
];

export const cascadeTool: ToolDef = {
  id: 'cascade',
  title: 'Receiver chain calculator',
  category: 'circuits',
  problem: "Where does my receiver's noise and distortion come from, and what is the weakest signal it hears?",
  technique: 'Friis noise cascade, IP3 cascade, sensitivity and SFDR, checked by a two-tone cubic simulation',
  keywords: ['friis', 'noise figure', 'cascade', 'ip3', 'intercept', 'sensitivity', 'mds', 'dynamic range', 'sfdr', 'lna', 'mixer', 'receiver'],
  fields: [
    {
      kind: 'table', key: 'stages', label: 'Stages (antenna first)', columns: STAGE_COLUMNS, minRows: 1, maxRows: 10,
      help: 'For a passive part (filter, cable, passive mixer) enter gain = −loss and NF = loss.',
      default: [[-1.5, 1.5, 60], [20, 1.2, 30], [-7, 7, 25], [30, 4, 35]],
    },
    { kind: 'number', key: 'bw', label: 'Noise bandwidth', unit: 'kHz', min: 0.1, max: 100000, step: 0.1, default: 2.4 },
    { kind: 'number', key: 'snrMin', label: 'SNR the demodulator needs', unit: 'dB', min: -30, max: 40, step: 0.1, default: 10 },
  ],
  presets: [
    { name: 'HF SDR (preselector, LNA, ADC)', values: { stages: [[-1.5, 1.5, 60], [12, 3.5, 38], [-1, 1, 60], [0, 28, 32]], bw: 2.4, snrMin: 6 } },
    { name: '2 m transverter (LNA, filter, mixer, IF amp)', values: { stages: [[20, 0.8, 32], [-2, 2, 60], [-7, 7, 22], [15, 3, 35]], bw: 2.5, snrMin: 10 } },
    { name: 'GPS L1 front end (LNA, SAW, mixer, IF)', values: { stages: [[28, 0.9, 10], [-2.5, 2.5, 50], [10, 10, 5], [30, 6, 15]], bw: 2000, snrMin: -20 } },
    { name: 'Wi-Fi 2.4 GHz receiver (20 MHz, 64-QAM)', values: { stages: [[-1, 1, 60], [15, 2, 15], [-1.5, 1.5, 50], [8, 9, 12], [20, 5, 20]], bw: 20000, snrMin: 25 } },
    { name: 'Textbook two-stage example (10 dB / 3 dB, 20 dB / 10 dB)', values: { stages: [[10, 3, 30], [20, 10, 40]], bw: 1000, snrMin: 10 } },
  ],
  run(inp) {
    const r = emptyResult();
    const stages: Stage[] = tab(inp, 'stages').map((row) => ({ gain: row[0]!, nf: row[1]!, oip3: row[2]! }));
    const bwK = num(inp, 'bw');
    const bwHz = bwK * 1e3;
    const snrMin = num(inp, 'snrMin');
    const c = cascade(stages);
    const mds = mdsDbm(c.nfDb, bwHz);
    const sens = mds + snrMin;
    const sfdr = sfdrDb(c.iip3Dbm, mds);
    const Fm1 = c.noiseContrib.reduce((a, b) => a + b, 0);
    const Te = T0 * Fm1;

    // Two-tone numerical check at two levels well below every stage's intercept.
    const p1 = c.iip3Dbm - 45;
    const p2 = p1 + 10;
    const s1 = twoTone(stages, p1);
    const s2 = twoTone(stages, p2);
    const slope = (s2.im3 - s1.im3) / (p2 - p1);
    const im3Analytic = 3 * p1 - 2 * c.iip3Dbm + c.gainDb;
    const iip3Sim = p1 + (s1.fund - s1.im3) / 2;

    const worstN = c.noiseContrib.indexOf(Math.max(...c.noiseContrib));
    const worstI = c.ip3Share.indexOf(Math.max(...c.ip3Share));
    r.metrics.push(
      metric('Cascaded noise figure', c.nfDb, 'dB', `T_e = ${fx(Te, 0)} K`),
      metric('Total gain', c.gainDb, 'dB', '', 1),
      metric('Input IP3', c.iip3Dbm, 'dBm', `output IP3 ${fx(c.oip3Dbm, 1)} dBm`, 1),
      metric('Noise floor (MDS)', mds, 'dBm', `in ${fx(bwK, 1)} kHz`, 1),
      metric('Sensitivity', sens, 'dBm', `for ${snrMin} dB SNR`, 1),
      metric('Spurious-free dynamic range', sfdr, 'dB', '', 1),
    );
    let gb = 0;
    const gBefore = stages.map((s) => { const v = gb; gb += s.gain; return v; });
    r.steps.push(
      `Friis: F = F1 + (F2 − 1)/G1 + (F3 − 1)/(G1G2) + … in linear terms. Contributions (F_i − 1)/G_before: ${c.noiseContrib.map((v, i) => `stage ${i + 1} ${fx(v, 4)}`).join(', ')}; F = 1 + ${fx(Fm1, 4)} = ${fx(1 + Fm1, 4)}, so NF = ${fx(c.nfDb, 2)} dB (T_e = 290·(F − 1) = ${fx(Te, 1)} K).`,
      `Gain adds in dB: ${stages.map((s) => fx(s.gain, 1)).join(' + ')} = ${fx(c.gainDb, 1)} dB.`,
      `Intercepts referred to the input: IIP3_i = OIP3_i − G_i, then 1/IIP3 = Σ G_before,i / IIP3_i (mW): ${stages.map((s, i) => `stage ${i + 1} ${fx(s.oip3 - s.gain, 1)} dBm seen as ${fx(s.oip3 - s.gain - gBefore[i]!, 1)} dBm at the antenna`).join('; ')}. Total IIP3 = ${fx(c.iip3Dbm, 2)} dBm.`,
      `Noise floor: MDS = −174 + 10 log(${fx(bwHz, 0)}) + ${fx(c.nfDb, 2)} = ${fx(mds, 2)} dBm. Needing ${snrMin} dB SNR, the sensitivity is ${fx(sens, 2)} dBm.`,
      `SFDR = ⅔(IIP3 − MDS) = ⅔(${fx(c.iip3Dbm, 2)} − (${fx(mds, 2)})) = ${fx(sfdr, 2)} dB: two equal tones at ${fx((2 * c.iip3Dbm + mds) / 3, 1)} dBm each bring IM3 up to the noise floor.`,
      `Check: two tones at ${fx(p1, 1)} and ${fx(p2, 1)} dBm pushed through the cubic stage models (1024 samples, single-bin DFT) give IM3 at the output of ${fx(s1.im3, 2)} and ${fx(s2.im3, 2)} dBm, a slope of ${fx(slope, 3)} dB/dB. The analytic IM3 = 3P_in − 2·IIP3 + G = ${fx(im3Analytic, 2)} dBm; the simulated IIP3 = ${fx(iip3Sim, 2)} dBm.`,
    );

    const labels = stages.map((_, i) => `stage ${i + 1}`);
    r.charts.push({
      kind: 'bar', title: 'Noise added by each stage, referred to the input', yLabel: 'K',
      bars: c.noiseContrib.map((v, i) => ({ label: labels[i]!, value: Number((v * T0).toFixed(2)), tone: i === worstN ? 1 : 0 })),
    });
    // Level diagram at the SFDR two-tone level
    const pt = (2 * c.iip3Dbm + mds) / 3;
    const xs = [0, ...stages.map((_, i) => i + 1)];
    const cg = [0, ...c.cumGainDb];
    const nfC = [0, ...c.cumNfDb];
    const ipC = [Infinity, ...c.cumIip3Dbm];
    r.charts.push({
      kind: 'xy', title: `Levels through the chain (two tones of ${fx(pt, 1)} dBm)`, xLabel: 'After stage (0 = antenna)', yLabel: 'dBm',
      series: [
        { name: 'signal (per tone)', x: xs, y: cg.map((g) => pt + g), style: 'step', tone: 0 },
        { name: 'noise floor', x: xs, y: cg.map((g, i) => KT0 + 10 * Math.log10(bwHz) + nfC[i]! + g), style: 'step', tone: 1 },
        { name: 'IM3', x: xs.slice(1), y: cg.slice(1).map((g, i) => 3 * pt - 2 * ipC[i + 1]! + g), style: 'step', tone: 2 },
      ],
    });
    const pin = linspace(mds - 20, c.iip3Dbm + 10, 61);
    const simLv = [p1 - 10, p1, p2, p2 + 5];
    const sims = simLv.map((p) => twoTone(stages, p));
    r.charts.push({
      kind: 'xy', title: 'Output power versus input power (per tone)', xLabel: 'Input (dBm)', yLabel: 'Output (dBm)',
      yMin: mds + c.gainDb - 30, yMax: c.oip3Dbm + 20,
      series: [
        { name: 'fundamental (slope 1)', x: pin, y: pin.map((p) => p + c.gainDb), tone: 0 },
        { name: 'IM3 (slope 3)', x: pin, y: pin.map((p) => 3 * p - 2 * c.iip3Dbm + c.gainDb), tone: 2 },
        { name: 'simulated fundamental', x: simLv, y: sims.map((s) => s.fund), style: 'points', tone: 0 },
        { name: 'simulated IM3', x: simLv, y: sims.map((s) => s.im3), style: 'points', tone: 2 },
      ],
      markers: [{ x: c.iip3Dbm, label: 'IIP3' }, { x: mds, label: 'MDS' }],
      hlines: [{ y: mds + c.gainDb, label: 'output noise' }],
    });
    r.tables.push({
      title: 'Stage by stage',
      columns: ['Stage', 'Gain (dB)', 'NF (dB)', 'OIP3 (dBm)', 'Noise share (%)', 'IM3 share (%)', 'NF so far (dB)', 'IIP3 so far (dBm)'],
      rows: stages.map((s, i) => [i + 1, fx(s.gain, 1), fx(s.nf, 2), fx(s.oip3, 1), fx((100 * c.noiseContrib[i]!) / Fm1, 1), fx(100 * c.ip3Share[i]!, 1), fx(c.cumNfDb[i]!, 2), fx(c.cumIip3Dbm[i]!, 1)]),
    });

    if (Fm1 > 0 && c.noiseContrib[worstN]! / Fm1 > 0.5 && worstN > 0) r.warnings.push(`Stage ${worstN + 1} adds over half the noise: more gain in front of it, or a quieter part there, lowers the noise figure.`);
    if (c.ip3Share[worstI]! > 0.5) r.warnings.push(`Stage ${worstI + 1} sets ${fx(c.ip3Share[worstI]! * 100, 0)} % of the distortion; ${worstI === stages.length - 1 && stages.length > 1 ? 'less gain ahead of it' : 'a stronger part there'} would raise the IIP3.`);
    stages.forEach((s, i) => { if (s.gain < 0 && s.nf + 0.05 < -s.gain) r.warnings.push(`Stage ${i + 1}: a passive part cannot have a noise figure below its loss (${fx(-s.gain, 1)} dB).`); });
    if (Math.abs(slope - 3) > 0.05) r.warnings.push(`The two-tone check gave an IM3 slope of ${fx(slope, 2)}, not 3: some stage is close to compression in the simulation.`);
    if (c.gainDb > 120) r.warnings.push('More than 120 dB of gain in one chain is very hard to keep stable.');
    r.warnings.push('Noise figures are referred to a 290 K source; a cold sky or a hot antenna changes the real sensitivity.');

    r.outputs = { nf: c.nfDb, gain: c.gainDb, iip3: c.iip3Dbm, mds, sfdr, sens, bw: bwK };
    r.data = { cascade: c, mds, sensitivity: sens, sfdr, twoTone: { pin: [p1, p2], out: [s1, s2], slope, im3Analytic } };
    return r;
  },
  method: [
    'Each stage is described by its gain G, noise factor F (NF = 10 log F) and output third-order intercept. Noise cascades by the Friis formula F = F1 + (F2 − 1)/G1 + (F3 − 1)/(G1G2) + …, so each stage’s excess noise is divided by the gain in front of it. The bar chart shows those terms as noise temperatures T_i = 290·(F_i − 1)/G_before.',
    'Third-order intercepts cascade in linear power units, referred to the input: 1/IIP3 = Σ G_before,i / IIP3_i, where IIP3_i = OIP3_i − G_i. This assumes the IM3 products of the stages add in phase, which is the usual worst case.',
    'The minimum discernible signal is the noise in the bandwidth: MDS = −174 dBm/Hz + 10 log B + NF. Adding the SNR the demodulator needs gives the sensitivity. The spurious-free dynamic range, SFDR = ⅔(IIP3 − MDS), is the ratio of the two-tone level at which IM3 just reaches the noise floor to that floor.',
    'As an independent check, every stage is modelled as the cubic y = a1x − a3x³ with a1 = √G and a3 = 2a1/(3·IIP3), the polynomial with exactly that gain and intercept. Two tones are sent through all stages in turn in the time domain and the fundamental and 2f1 − f2 products are measured with a DFT. Well below compression the IM3 rises 3 dB per dB, and its level matches the analytic cascade.',
  ],
  limits: [
    'Mismatch between stages, image noise in mixers and filter selectivity are not modelled; a stage’s numbers are taken at the signal frequency.',
    'IP3 addition assumes in-phase IM3 (worst case); real chains can be a few dB better.',
    'Compression (P1dB), reciprocal mixing and ADC quantisation are outside this model.',
  ],
  references: [
    'H. T. Friis, “Noise figures of radio receivers,” Proc. IRE 32(7), 419–422, 1944.',
    'D. M. Pozar, Microwave Engineering, 4th ed., Wiley 2012, §10.1–10.3.',
    'U. L. Rohde, J. Whitaker, H. Zahnd, Communications Receivers, 4th ed., McGraw-Hill 2017, ch. 3.',
  ],
  chains: [{ to: 'link', label: 'Use this noise figure in a link budget', map: (o) => ({ nf: Math.min(30, Number(o.nf!.toFixed(2))), bw: o.bw! }) }],
};
