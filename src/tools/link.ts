// Tool: link budget, fade margin and outage under Rayleigh / Rice fading.
import { num, str } from '../core/validate.js';
import { marcumQ1 } from '../core/special.js';
import { Rng, wilson } from '../core/rng.js';
import { fx, logspace, linspace, metric } from './common.js';
import { emptyResult, type ToolDef } from './types.js';

export const C0 = 299792458;
const KB = 1.380649e-23;
const T0 = 290;

/** Free-space path loss in dB, 20·log10(4πd/λ), with d in km and f in MHz. */
export function fsplDb(distKm: number, freqMHz: number): number {
  const lam = C0 / (freqMHz * 1e6);
  return 20 * Math.log10((4 * Math.PI * distKm * 1000) / lam);
}

/** Thermal noise density kT₀ at 290 K, in dBm/Hz (≈ −174). */
export const noiseDensityDbmHz = (): number => 10 * Math.log10(KB * T0) + 30;

/** Outage probability P(γ < γ_req) for mean margin M (dB) under Rice fading
 *  with factor K (linear; K = 0 is Rayleigh). Mean power normalised to 1. */
export function riceOutage(marginDb: number, kLin: number): number {
  const m = 10 ** (marginDb / 10);
  if (kLin <= 0) return -Math.expm1(-1 / m);
  const a = Math.sqrt(2 * kLin);
  const b = Math.sqrt((2 * (kLin + 1)) / m);
  return Math.min(1, Math.max(0, 1 - marcumQ1(a, b)));
}

/** Rayleigh closed form, 1 − exp(−1/M). */
export const rayleighOutage = (marginDb: number): number => -Math.expm1(-1 / 10 ** (marginDb / 10));

/** Seeded Monte Carlo of the Rice power: fraction of draws below 1/M. */
export function riceOutageMC(marginDb: number, kLin: number, n = 200000, seed = 20240611): { p: number; lo: number; hi: number; n: number } {
  const rng = new Rng(seed);
  const thr = 1 / 10 ** (marginDb / 10);
  const nu = Math.sqrt(kLin / (kLin + 1));
  const s = Math.sqrt(1 / (2 * (kLin + 1)));
  let hits = 0;
  for (let i = 0; i < n; i++) {
    const x = nu + s * rng.normal();
    const y = s * rng.normal();
    if (x * x + y * y < thr) hits++;
  }
  const ci = wilson(hits, n);
  return { p: hits / n, lo: ci.lo, hi: ci.hi, n };
}

export interface Budget {
  lam: number;
  fspl: number;
  eirp: number;
  prx: number;
  n0: number;
  noise: number;
  snr: number;
  ebn0: number;
  margin: number;
}

export function budget(o: { freq: number; ptx: number; gtx: number; grx: number; dist: number; ltx: number; lrx: number; extra: number; nf: number; bw: number; rate: number; snrReq: number }): Budget {
  const lam = C0 / (o.freq * 1e6);
  const fspl = fsplDb(o.dist, o.freq);
  const eirp = o.ptx - o.ltx + o.gtx;
  const prx = eirp - fspl - o.extra + o.grx - o.lrx;
  const n0 = noiseDensityDbmHz() + o.nf;
  const noise = n0 + 10 * Math.log10(o.bw * 1000);
  const snr = prx - noise;
  const ebn0 = prx - n0 - 10 * Math.log10(o.rate * 1000);
  return { lam, fspl, eirp, prx, n0, noise, snr, ebn0, margin: snr - o.snrReq };
}

const pct = (p: number): string => (p < 1e-4 ? p.toExponential(2) : (p * 100).toFixed(p < 0.01 ? 4 : 2) + ' %');

export const linkTool: ToolDef = {
  id: 'link',
  title: 'Link budget & fade margin',
  category: 'propagation',
  problem: 'Will my link work, and how often will it drop out?',
  technique: 'Friis free-space loss, kTB·NF noise floor, fade margin, Rayleigh and Rice outage (Marcum Q) checked by seeded Monte Carlo',
  keywords: ['link budget', 'friis', 'path loss', 'fspl', 'eirp', 'snr', 'eb/n0', 'noise floor', 'fade margin', 'rayleigh', 'rice', 'outage', 'availability', 'range'],
  fields: [
    { kind: 'number', key: 'freq', label: 'Frequency', unit: 'MHz', min: 1, max: 100000, step: 0.001, default: 145 },
    { kind: 'number', key: 'ptx', label: 'Transmitter power', unit: 'dBm', help: '30 dBm = 1 W, 40 dBm = 10 W.', min: -40, max: 70, step: 0.1, default: 37 },
    { kind: 'number', key: 'gtx', label: 'Transmit antenna gain', unit: 'dBi', min: -20, max: 60, step: 0.1, default: 2.15 },
    { kind: 'number', key: 'grx', label: 'Receive antenna gain', unit: 'dBi', min: -20, max: 60, step: 0.1, default: 2.15 },
    { kind: 'number', key: 'dist', label: 'Distance', unit: 'km', min: 0.001, max: 1000, step: 0.001, default: 20 },
    { kind: 'number', key: 'ltx', label: 'Transmit feeder loss', unit: 'dB', min: 0, max: 30, step: 0.1, default: 1.5 },
    { kind: 'number', key: 'lrx', label: 'Receive feeder loss', unit: 'dB', min: 0, max: 30, step: 0.1, default: 1.5 },
    { kind: 'number', key: 'extra', label: 'Extra path loss', unit: 'dB', help: 'Diffraction, walls, foliage, rain. Negative for a two-ray enhancement.', min: -10, max: 200, step: 0.1, default: 20 },
    { kind: 'number', key: 'nf', label: 'Receiver noise figure', unit: 'dB', min: 0, max: 30, step: 0.1, default: 6 },
    { kind: 'number', key: 'bw', label: 'Noise bandwidth', unit: 'kHz', min: 0.01, max: 1000000, step: 0.01, default: 12 },
    { kind: 'number', key: 'rate', label: 'Bit rate', unit: 'kbit/s', min: 0.001, max: 1000000, step: 0.001, default: 1.2 },
    { kind: 'number', key: 'snrReq', label: 'Required SNR', unit: 'dB', help: 'What the demodulator needs, e.g. 12 dB for clear FM voice, −20 dB for LoRa SF12.', min: -30, max: 50, step: 0.1, default: 12 },
    {
      kind: 'select',
      key: 'fade',
      label: 'Fading',
      options: [
        { value: 'none', label: 'None (steady signal)' },
        { value: 'rayleigh', label: 'Rayleigh (no direct path)' },
        { value: 'rice', label: 'Rice (direct path plus scatter)' },
      ],
      default: 'rayleigh',
    },
    { kind: 'number', key: 'kfac', label: 'Rice K factor', unit: 'dB', help: 'Direct-to-scattered power ratio. Used only for Rice fading.', min: -10, max: 30, step: 0.1, default: 6 },
  ],
  presets: [
    { name: '2 m FM simplex, 20 km', values: { freq: 145, ptx: 37, gtx: 2.15, grx: 2.15, dist: 20, ltx: 1.5, lrx: 1.5, extra: 20, nf: 6, bw: 12, rate: 1.2, snrReq: 12, fade: 'rayleigh', kfac: 6 } },
    { name: '5.8 GHz point-to-point, 10 km', values: { freq: 5800, ptx: 25, gtx: 23, grx: 23, dist: 10, ltx: 0.5, lrx: 0.5, extra: 2, nf: 6, bw: 20000, rate: 50000, snrReq: 20, fade: 'rice', kfac: 12 } },
    { name: 'LoRa 868 MHz SF12, 5 km', values: { freq: 868, ptx: 14, gtx: 2, grx: 2, dist: 5, ltx: 0.5, lrx: 0.5, extra: 35, nf: 6, bw: 125, rate: 0.293, snrReq: -20, fade: 'rayleigh', kfac: 6 } },
    { name: 'Wi-Fi 2.4 GHz indoors, 100 m', values: { freq: 2437, ptx: 20, gtx: 2, grx: 2, dist: 0.1, ltx: 0, lrx: 0, extra: 15, nf: 7, bw: 20000, rate: 24000, snrReq: 18, fade: 'rice', kfac: 3 } },
  ],
  run(inp) {
    const r = emptyResult();
    const o = {
      freq: num(inp, 'freq'), ptx: num(inp, 'ptx'), gtx: num(inp, 'gtx'), grx: num(inp, 'grx'), dist: num(inp, 'dist'),
      ltx: num(inp, 'ltx'), lrx: num(inp, 'lrx'), extra: num(inp, 'extra'), nf: num(inp, 'nf'), bw: num(inp, 'bw'),
      rate: num(inp, 'rate'), snrReq: num(inp, 'snrReq'),
    };
    const fade = str(inp, 'fade');
    const kDb = num(inp, 'kfac');
    const kLin = fade === 'rice' ? 10 ** (kDb / 10) : 0;
    const b = budget(o);
    const M = b.margin;
    const outage = fade === 'none' ? (M >= 0 ? 0 : 1) : riceOutage(M, kLin);
    const avail = (1 - outage) * 100;
    const rangeZero = o.dist * 10 ** (M / 20);
    const fadeName = fade === 'none' ? 'no fading' : fade === 'rayleigh' ? 'Rayleigh fading' : `Rice fading, K = ${fx(kDb, 1)} dB`;

    r.metrics.push(
      metric('Received power', b.prx, 'dBm'),
      metric('SNR', b.snr, 'dB', `in ${fx(o.bw, 2)} kHz`),
      metric('Eb/N0', b.ebn0, 'dB', `at ${fx(o.rate, 3)} kbit/s`),
      metric('Fade margin', M, 'dB', M < 0 ? 'below requirement' : M < 10 ? 'thin' : 'comfortable'),
      metric('Outage', pct(outage), '', fadeName),
      metric('Availability', avail, '%', '', avail > 99.9 ? 4 : 2),
      metric('Free-space range at 0 dB margin', rangeZero, 'km', '', 3),
    );

    const fGHz = o.freq / 1000;
    r.steps.push(
      `Free-space path loss L = 20·log10(4πd/λ) = 92.45 + 20·log10(${fx(fGHz, 4)} GHz) + 20·log10(${fx(o.dist, 3)} km) = ${fx(b.fspl, 2)} dB (λ = ${fx(b.lam, 4)} m).`,
      `EIRP = P_tx − L_tx + G_tx = ${fx(o.ptx, 1)} − ${fx(o.ltx, 1)} + ${fx(o.gtx, 2)} = ${fx(b.eirp, 2)} dBm.`,
      `Received power P_rx = EIRP − L_fs − L_extra + G_rx − L_rx = ${fx(b.eirp, 2)} − ${fx(b.fspl, 2)} − ${fx(o.extra, 1)} + ${fx(o.grx, 2)} − ${fx(o.lrx, 1)} = ${fx(b.prx, 2)} dBm.`,
      `Noise floor N = kT₀ + 10·log10(B) + NF = ${fx(noiseDensityDbmHz(), 2)} + ${fx(10 * Math.log10(o.bw * 1000), 2)} + ${fx(o.nf, 1)} = ${fx(b.noise, 2)} dBm, so SNR = ${fx(b.prx, 2)} − (${fx(b.noise, 2)}) = ${fx(b.snr, 2)} dB.`,
      `Eb/N0 = SNR + 10·log10(B/R) = ${fx(b.snr, 2)} + 10·log10(${fx(o.bw * 1000, 0)} / ${fx(o.rate * 1000, 1)}) = ${fx(b.ebn0, 2)} dB.`,
      `Fade margin M = SNR − SNR_req = ${fx(b.snr, 2)} − ${fx(o.snrReq, 1)} = ${fx(M, 2)} dB (linear ${fx(10 ** (M / 10), 3)}).`,
    );
    if (fade === 'rayleigh') {
      r.steps.push(`Rayleigh outage P = 1 − exp(−1/M) = 1 − exp(−1/${fx(10 ** (M / 10), 3)}) = ${pct(outage)}; availability ${fx(avail, 4)} %.`);
    } else if (fade === 'rice') {
      const a = Math.sqrt(2 * kLin);
      const bb = Math.sqrt((2 * (kLin + 1)) / 10 ** (M / 10));
      r.steps.push(`Rice outage P = 1 − Q₁(√(2K), √(2(K+1)/M)) = 1 − Q₁(${fx(a, 3)}, ${fx(bb, 3)}) = ${pct(outage)} with K = ${fx(kLin, 2)}; availability ${fx(avail, 4)} %.`);
    } else {
      r.steps.push(`With a steady signal the link either works (M ≥ 0) or not: outage ${outage === 0 ? '0' : '100 %'}.`);
    }

    // Monte Carlo check of the fading statistics.
    let mc: ReturnType<typeof riceOutageMC> | null = null;
    if (fade !== 'none') {
      mc = riceOutageMC(M, kLin);
      const agree = outage >= mc.lo && outage <= mc.hi;
      r.steps.push(
        `Monte Carlo check: ${mc.n.toLocaleString('en')} seeded draws of |ν + σ(n₁ + j n₂)|² gave outage ${pct(mc.p)}, 95 % interval ${pct(mc.lo)} to ${pct(mc.hi)}: the formula ${agree ? 'lies inside it' : 'lies just outside it, which a 95 % interval allows one time in twenty'}.`,
      );
      const wide = wilson(Math.round(mc.p * mc.n), mc.n, 3.29);
      if ((outage < wide.lo || outage > wide.hi) && outage > 50 / mc.n) r.warnings.push('The Monte Carlo check disagrees with the analytic outage; please report this case.');
      if (outage < 10 / mc.n) r.warnings.push(`Outage below ${fx(10 / mc.n, 1)} is too rare for the Monte Carlo check to resolve; the analytic value stands on its own.`);
    }

    // Level diagram through the chain.
    const lv = [
      { label: 'Tx output', v: o.ptx },
      { label: 'after Tx feeder', v: o.ptx - o.ltx },
      { label: 'EIRP', v: b.eirp },
      { label: 'after free space', v: b.eirp - b.fspl },
      { label: 'after extra loss', v: b.eirp - b.fspl - o.extra },
      { label: 'after Rx antenna', v: b.eirp - b.fspl - o.extra + o.grx },
      { label: 'Rx input', v: b.prx },
    ];
    r.charts.push({
      kind: 'xy',
      title: 'Level diagram',
      xLabel: 'Stage',
      yLabel: 'Level (dBm)',
      series: [{ name: 'signal level', x: lv.map((_, i) => i), y: lv.map((s) => s.v), style: 'step' }],
      markers: lv.map((s, i) => ({ x: i, label: s.label })),
      hlines: [
        { y: b.noise, label: `noise floor ${fx(b.noise, 1)} dBm` },
        { y: b.noise + o.snrReq, label: `required ${fx(b.noise + o.snrReq, 1)} dBm` },
      ],
    });

    const dmin = Math.max(0.001, o.dist / 30);
    const dmax = Math.min(40000, o.dist * 30);
    const ds = logspace(dmin, dmax, 81);
    r.charts.push({
      kind: 'xy',
      title: 'Mean SNR against distance',
      xLabel: 'Distance (km)',
      yLabel: 'SNR (dB)',
      xLog: true,
      series: [{ name: 'SNR', x: ds, y: ds.map((d) => budget({ ...o, dist: d }).snr) }],
      hlines: [{ y: o.snrReq, label: 'required' }],
      markers: [{ x: o.dist, label: 'this link' }],
    });

    const ms = linspace(-5, 40, 91);
    const floor = 1e-7;
    const kChart = fade === 'rice' ? kLin : 10 ** (kDb / 10);
    r.charts.push({
      kind: 'xy',
      title: 'Outage against fade margin',
      xLabel: 'Fade margin (dB)',
      yLabel: 'Outage probability',
      yLog: true,
      yMin: floor,
      yMax: 1,
      series: [
        { name: 'Rayleigh', x: ms, y: ms.map((m) => Math.max(floor, rayleighOutage(m))) },
        { name: `Rice K = ${fx(10 * Math.log10(kChart), 1)} dB`, x: ms, y: ms.map((m) => Math.max(floor, riceOutage(m, kChart))), tone: 1 },
      ],
      markers: [{ x: M, label: 'this link' }],
    });

    r.tables.push({
      title: 'Budget',
      columns: ['Item', 'Value', 'Unit'],
      rows: [
        ['Transmitter power', fx(o.ptx, 2), 'dBm'],
        ['Tx feeder loss', fx(-o.ltx, 2), 'dB'],
        ['Tx antenna gain', fx(o.gtx, 2), 'dBi'],
        ['EIRP', fx(b.eirp, 2), 'dBm'],
        ['Free-space loss', fx(-b.fspl, 2), 'dB'],
        ['Extra loss', fx(-o.extra, 2), 'dB'],
        ['Rx antenna gain', fx(o.grx, 2), 'dBi'],
        ['Rx feeder loss', fx(-o.lrx, 2), 'dB'],
        ['Received power', fx(b.prx, 2), 'dBm'],
        ['Noise floor', fx(b.noise, 2), 'dBm'],
        ['SNR', fx(b.snr, 2), 'dB'],
        ['Required SNR', fx(o.snrReq, 2), 'dB'],
        ['Fade margin', fx(M, 2), 'dB'],
      ],
    });
    if (M < 0) r.warnings.push(`The mean signal is ${fx(-M, 1)} dB short of what the receiver needs: more power, gain or less bandwidth, or a shorter path.`);
    if (o.rate * 1000 > o.bw * 1000 * 20) r.warnings.push('The bit rate is far above the noise bandwidth; check the bandwidth and rate units.');
    if (o.dist * 1000 < 10 * b.lam) r.warnings.push('The antennas may be in each other\'s near field; Friis does not hold there.');

    r.outputs = { snrDb: b.snr, prxDbm: b.prx, ebn0: b.ebn0, marginDb: M, outage, freqMHz: o.freq };
    r.data = { budget: b, levels: lv, outage, availabilityPct: avail, monteCarlo: mc, fade, kLinear: kLin };
    return r;
  },
  method: [
    'Free-space loss follows from the Friis equation: P_rx/P_tx = G_tx G_rx (λ/4πd)², so L_fs = 20·log10(4πd/λ) = 92.45 + 20·log10 f(GHz) + 20·log10 d(km) dB. The budget adds feeder losses, antenna gains and an extra-loss term for anything free space leaves out (diffraction, walls, foliage, rain).',
    'Noise power is kT₀B·F: with T₀ = 290 K, kT₀ = −173.98 dBm/Hz, so N = −174 + 10·log10 B(Hz) + NF dB. SNR = P_rx − N. Eb/N0 refers the same carrier power to one bit: Eb/N0 = SNR + 10·log10(B/R).',
    'Fade margin M is how far the mean SNR sits above the SNR the demodulator needs. With multipath the instantaneous power γ is random. With no direct path the envelope is Rayleigh and γ is exponential, so P(γ < γ_req) = 1 − exp(−1/M). With a direct path of K times the scattered power the envelope is Rice and P = 1 − Q₁(√(2K), √(2(K+1)/M)), where Q₁ is the Marcum Q function, evaluated by integrating the Rice density.',
    'Every fading result is checked by a seeded Monte Carlo of 200 000 draws of |ν + σ(n₁ + j n₂)|² with ν² = K/(K+1) and 2σ² = 1/(K+1); the analytic outage should fall inside the 95 % Wilson interval of the simulated one.',
  ],
  limits: [
    'Free-space plus a fixed extra loss: use the terrain and two-ray tools to estimate the extra loss for a real path.',
    'Outage here is for flat (narrowband) fading of the mean signal: it is the fraction of time or locations below threshold, not a time-series or fade-duration model. Shadowing (log-normal) is not included.',
    'Interference, antenna pointing loss and polarisation mismatch are not included; add them to the extra loss.',
  ],
  references: [
    'H. T. Friis, "A note on a simple transmission formula", Proc. IRE 34(5), 1946, pp. 254–256.',
    'ITU-R P.525-4, Calculation of free-space attenuation, 2019.',
    'M. K. Simon, M.-S. Alouini, Digital Communication over Fading Channels, 2nd ed., Wiley 2005, ch. 2 and 4.',
    'T. S. Rappaport, Wireless Communications: Principles and Practice, 2nd ed., Prentice Hall 2002, ch. 4–5.',
  ],
  chains: [{ to: 'ber', label: 'Find the bit error rate at this Eb/N0', map: (o) => ({ ebn0: Number(Math.min(30, Math.max(-5, o.ebn0!)).toFixed(2)) }) }],
};
