// Tool: bandpass (under-)sampling planner for direct-sampling SDR receivers.
import { num } from '../core/validate.js';
import { fx, logspace, metric } from './common.js';
import { emptyResult, type ToolDef, type Series } from './types.js';

export interface Zone {
  n: number; // Nyquist zone that holds the band
  lo: number; // lowest valid fs, 2 f_H / n
  hi: number; // highest valid fs, 2 f_L / (n − 1) (Infinity for n = 1)
}

/** Vaughan, Scott & White (1991): 2f_H/n ≤ fs ≤ 2f_L/(n−1), n = 1 … ⌊f_H/B⌋. */
export function sampleZones(fl: number, fh: number): Zone[] {
  const B = fh - fl;
  if (!(B > 0) || !(fl >= 0)) throw new Error('The upper band edge must be above the lower edge.');
  const nMax = Math.floor(fh / B + 1e-12);
  const out: Zone[] = [];
  for (let n = 1; n <= nMax; n++) {
    const lo = (2 * fh) / n;
    const hi = n === 1 ? Infinity : (2 * fl) / (n - 1);
    if (lo <= hi * (1 + 1e-12)) out.push({ n, lo, hi });
  }
  return out;
}

export function zoneOf(fl: number, fh: number, fs: number): Zone | undefined {
  return sampleZones(fl, fh).find((z) => fs >= z.lo * (1 - 1e-12) && fs <= z.hi * (1 + 1e-12));
}

/** Frequency a tone at f appears at after sampling at fs (0 … fs/2). */
export function fold(f: number, fs: number): number {
  const m = ((f % fs) + fs) % fs;
  return m > fs / 2 ? fs - m : m;
}

/**
 * Brute-force check, independent of the zone formula: sample the band densely,
 * fold every frequency into 0 … fs/2 and require the map to be one-to-one
 * (strictly monotone), i.e. no two parts of the band land on the same frequency.
 */
export function bruteValid(fl: number, fh: number, fs: number, nPts = 2001): boolean {
  let dir = 0;
  let prev = fold(fl, fs);
  for (let i = 1; i < nPts; i++) {
    const a = fold(fl + ((fh - fl) * i) / (nPts - 1), fs);
    const d = a - prev;
    const s = d > 0 ? 1 : d < 0 ? -1 : 0;
    if (s === 0) return false;
    if (dir === 0) dir = s;
    else if (s !== dir) return false;
    prev = a;
  }
  return true;
}

/** Where the band lands in the first Nyquist zone, and whether it is mirrored. */
export function landing(fl: number, fh: number, fs: number, n: number): { lo: number; hi: number; inverted: boolean } {
  const inverted = n % 2 === 0;
  if (!inverted) return { lo: fl - ((n - 1) * fs) / 2, hi: fh - ((n - 1) * fs) / 2, inverted };
  return { lo: (n * fs) / 2 - fh, hi: (n * fs) / 2 - fl, inverted };
}

export const quantSnr = (bits: number): number => 6.02 * bits + 1.76;
export const jitterSnr = (fHz: number, sigmaS: number): number => -20 * Math.log10(2 * Math.PI * fHz * sigmaS);
export const combineSnr = (a: number, b: number): number => -10 * Math.log10(10 ** (-a / 10) + 10 ** (-b / 10));

export const bpsampTool: ToolDef = {
  id: 'bpsamp',
  title: 'Bandpass sampling planner',
  category: 'signals',
  problem: 'For an SDR, which ADC sample rates capture a band directly without aliasing, and where does the band land?',
  technique: 'Vaughan–Scott–White sampling zones with guard bands, spectrum folding, brute-force alias check, quantisation + jitter SNR',
  keywords: ['undersampling', 'bandpass sampling', 'sdr', 'adc', 'nyquist zone', 'aliasing', 'jitter', 'sample rate', 'direct sampling', 'if sampling'],
  fields: [
    { kind: 'number', key: 'fl', label: 'Band lower edge', unit: 'MHz', min: 0.01, max: 6000, step: 0.001, default: 20 },
    { kind: 'number', key: 'fh', label: 'Band upper edge', unit: 'MHz', min: 0.02, max: 6000, step: 0.001, default: 25 },
    { kind: 'number', key: 'guard', label: 'Guard band', unit: '% of B', help: 'Extra room added around the band (half each side) for the anti-alias filter skirts and clock tolerance.', min: 0, max: 100, step: 1, default: 10 },
    { kind: 'number', key: 'bits', label: 'ADC resolution', unit: 'bits', min: 4, max: 18, integer: true, default: 12 },
    { kind: 'number', key: 'jitter', label: 'Aperture + clock jitter (rms)', unit: 'ps', min: 0.01, max: 100, step: 0.01, default: 0.5 },
    { kind: 'number', key: 'fsMax', label: 'Fastest ADC clock', unit: 'MHz', min: 1, max: 10000, step: 0.1, default: 250 },
  ],
  presets: [
    { name: 'Textbook: 20–25 MHz band', values: { fl: 20, fh: 25, guard: 0, bits: 12, jitter: 0.5, fsMax: 250 } },
    { name: '70 MHz IF, 20 MHz wide', values: { fl: 60, fh: 80, guard: 20, bits: 14, jitter: 0.15, fsMax: 250 } },
    { name: 'FM broadcast band direct', values: { fl: 87.5, fh: 108, guard: 15, bits: 12, jitter: 0.5, fsMax: 125 } },
    { name: '2 m amateur band', values: { fl: 144, fh: 146, guard: 50, bits: 14, jitter: 0.2, fsMax: 65 } },
    { name: 'GPS L1 front-end (±1 MHz)', values: { fl: 1574.42, fh: 1576.42, guard: 100, bits: 8, jitter: 1, fsMax: 40 } },
  ],
  run(inp) {
    const r = emptyResult();
    const fl = num(inp, 'fl');
    const fh = num(inp, 'fh');
    const guard = num(inp, 'guard');
    const bits = num(inp, 'bits');
    const jit = num(inp, 'jitter');
    const fsMax = num(inp, 'fsMax');
    if (!(fh > fl)) throw new Error('The upper band edge must be above the lower edge.');
    const B = fh - fl;
    const G = (guard / 100) * B;
    const gl = fl - G / 2;
    const gh = fh + G / 2;
    if (gl <= 0) throw new Error('The guard band reaches below 0 Hz; this is a baseband signal, sample it at 2 × f_H or more.');
    if ((gh / (gh - gl)) > 2e6) throw new Error('The band is too narrow for its frequency (more than two million zones); widen it or the guard band.');
    const zones = sampleZones(gl, gh);
    const usable = zones.filter((z) => z.lo <= fsMax);
    if (!usable.length) throw new Error(`No valid sample rate at or below ${fsMax} MHz; the slowest choice needs ${fx(zones[zones.length - 1]!.lo, 3)} MHz.`);
    // Lowest valid rate: the bottom edge of the highest zone (for the guarded band).
    const best = usable.reduce((a, z) => (z.lo < a.lo ? z : a));
    const fs = best.lo;
    const zTrue = zoneOf(fl, fh, fs);
    const n = zTrue ? zTrue.n : best.n;
    const land = landing(fl, fh, fs, n);
    const brute = bruteValid(fl, fh, fs);
    const zw = Math.min(best.hi, fsMax) - best.lo;
    const tolPpm = Number.isFinite(best.hi) ? ((best.hi - best.lo) / best.lo) * 1e6 : Infinity;
    const q = quantSnr(bits);
    const jSnr = jitterSnr(fh * 1e6, jit * 1e-12);
    const snr = combineSnr(q, jSnr);
    const centreFs = (4 * (fl + fh) * 0.5) / (2 * n - 1);

    r.metrics.push(
      metric('Lowest safe sample rate', fs, 'MHz', `guard ${fx(guard, 0)} % included`, 4),
      metric('Nyquist zone', String(n), '', land.inverted ? 'even zone: spectrum inverted' : 'odd zone: spectrum upright'),
      metric('Band lands at', `${fx(land.lo, 3)} – ${fx(land.hi, 3)}`, 'MHz', `0 … ${fx(fs / 2, 3)} MHz first zone`),
      metric('Room inside the zone', Number.isFinite(zw) ? zw : 'open', Number.isFinite(zw) ? 'MHz' : undefined, Number.isFinite(tolPpm) ? `clock may rise ${fx(tolPpm, 0)} ppm` : 'any rate above'),
      metric(`ADC SNR at ${fx(fh, 1)} MHz`, snr, 'dB', `${bits}-bit ideal ${fx(q, 1)} dB, jitter limit ${fx(jSnr, 1)} dB`),
      metric('Valid zones', String(zones.length), '', `${usable.length} at or below ${fx(fsMax, 0)} MHz`),
    );

    r.steps.push(
      `Band ${fx(fl, 3)}–${fx(fh, 3)} MHz, B = ${fx(B, 3)} MHz. A ${fx(guard, 0)} % guard (${fx(G, 3)} MHz) widens it to ${fx(gl, 3)}–${fx(gh, 3)} MHz for planning.`,
      `Zones exist for n = 1 … ⌊f_H/B⌋ = ⌊${fx(gh, 3)}/${fx(gh - gl, 3)}⌋ = ${Math.floor(gh / (gh - gl) + 1e-12)}; ${zones.length} of them are non-empty.`,
      `Highest usable zone n = ${best.n}: 2f_H/n = 2·${fx(gh, 3)}/${best.n} = ${fx(best.lo, 4)} MHz ≤ fs ≤ ${Number.isFinite(best.hi) ? `2f_L/(n−1) = 2·${fx(gl, 3)}/${best.n - 1} = ${fx(best.hi, 4)} MHz` : '∞'}. Choose fs = ${fx(fs, 4)} MHz.`,
      `The band sits in Nyquist zone ${n} (${fx(((n - 1) * fs) / 2, 3)}–${fx((n * fs) / 2, 3)} MHz) and folds to ${fx(land.lo, 3)}–${fx(land.hi, 3)} MHz${land.inverted ? ', mirrored because n is even (f_out = n·fs/2 − f_in)' : ' (f_out = f_in − (n−1)·fs/2)'}.`,
      `Brute-force check: folded ${2001} frequencies across the band at fs = ${fx(fs, 4)} MHz; the map is ${brute ? 'one-to-one, so nothing overlaps' : 'NOT one-to-one'}.`,
      `Quantisation SNR = 6.02·${bits} + 1.76 = ${fx(q, 2)} dB; jitter SNR = −20 log₁₀(2π·${fx(fh, 3)} MHz·${fx(jit, 2)} ps) = ${fx(jSnr, 2)} dB; together −10 log₁₀(10^(−${fx(q, 1)}/10) + 10^(−${fx(jSnr, 1)}/10)) = ${fx(snr, 2)} dB.`,
      `If the clock is adjustable, fs = 4f_c/(2n − 1) = ${fx(centreFs, 4)} MHz puts the band centre at fs/4 (the middle of the zone, ${fx(centreFs / 4, 3)} MHz), which gives the most room on both sides.`,
    );

    // Wedge diagram around the chosen zone.
    const xPt = fh / B;
    const N = Math.floor(gh / (gh - gl) + 1e-12);
    const nLo = Math.max(1, best.n - 6);
    const nHi = Math.min(N, best.n + 2);
    const X = Math.max(xPt * 1.25, nHi + 1, 4);
    const yTop = Math.min(2 * X, Math.max(4, (2.5 * fs) / B));
    const wedges: Series[] = [];
    for (let k = nLo; k <= nHi; k++) {
      // Region between y = 2x/k (lower) and y = 2(x − 1)/(k − 1) (upper), for x ≥ k.
      const xs = [k, X];
      const lower = xs.map((x) => (2 * x) / k);
      const upper = k === 1 ? [yTop, yTop] : xs.map((x) => (2 * (x - 1)) / (k - 1));
      wedges.push({ name: `zone ${k}`, x: [k, X, X, k, k], y: [lower[0]!, lower[1]!, Math.min(upper[1]!, yTop * 1.5), Math.min(upper[0]!, yTop * 1.5), lower[0]!], style: 'line', tone: k % 6 });
    }
    wedges.push({ name: 'this design', x: [xPt], y: [fs / B], style: 'points', tone: 7 });
    r.charts.push({
      kind: 'xy',
      title: 'Allowed sample rates (wedge diagram: inside an outlined wedge is alias-free)',
      xLabel: 'Upper band edge / bandwidth, f_H/B',
      yLabel: 'Sample rate / bandwidth, fs/B',
      yMin: 0,
      yMax: yTop,
      series: wedges,
    });

    // Spectrum folding.
    const xMax = Math.max(fh * 1.08, fs * 0.6);
    const lf = fold(fl, fs);
    const hf = fold(fh, fs);
    const lines = Math.ceil((2 * xMax) / fs);
    r.charts.push({
      kind: 'xy',
      title: `Where the band lands at fs = ${fx(fs, 3)} MHz (ramp height marks the high edge)`,
      xLabel: 'Frequency (MHz)',
      yLabel: 'Relative level',
      yMin: 0,
      yMax: 1.2,
      series: [
        { name: 'band at RF', x: [fl, fl, fh, fh], y: [0, 0.5, 1, 0], style: 'line', tone: 0 },
        { name: land.inverted ? 'after sampling (inverted)' : 'after sampling', x: [lf, lf, hf, hf], y: [0, 0.5, 1, 0], style: 'line', tone: 1 },
      ],
      ...(lines <= 40 ? { markers: Array.from({ length: lines }, (_, k) => ({ x: ((k + 1) * fs) / 2, label: k === 0 ? 'fs/2' : `${k + 1}·fs/2` })) } : {}),
    });

    // ADC SNR against input frequency.
    const fAx = logspace(Math.max(0.1, Math.min(fl, 1)), Math.max(10 * fh, 100), 120);
    r.charts.push({
      kind: 'xy',
      title: `ADC SNR with ${fx(jit, 2)} ps rms jitter`,
      xLabel: 'Input frequency (MHz)',
      yLabel: 'SNR (dB)',
      xLog: true,
      series: [
        { name: `${bits}-bit quantisation`, x: [fAx[0]!, fAx[fAx.length - 1]!], y: [q, q], style: 'dash', tone: 2 },
        { name: 'jitter limit', x: fAx, y: fAx.map((f) => jitterSnr(f * 1e6, jit * 1e-12)), style: 'dash', tone: 3 },
        { name: 'combined', x: fAx, y: fAx.map((f) => combineSnr(q, jitterSnr(f * 1e6, jit * 1e-12))), tone: 0 },
      ],
      markers: [
        { x: fl, label: 'f_L' },
        { x: fh, label: 'f_H' },
      ],
      yMin: Math.max(0, Math.min(q, jitterSnr(fAx[fAx.length - 1]! * 1e6, jit * 1e-12)) - 10),
      yMax: q + 10,
    });

    const rows = usable
      .slice()
      .sort((a, b) => a.lo - b.lo)
      .slice(0, 30)
      .map((z) => {
        const mid = Number.isFinite(z.hi) ? Math.min(0.5 * (z.lo + z.hi), fsMax) : Math.min(z.lo * 1.25, fsMax);
        const ok = bruteValid(gl, gh, mid);
        return [z.n, z.n % 2 === 0 ? 'inverted' : 'upright', fx(z.lo, 4), Number.isFinite(z.hi) ? fx(Math.min(z.hi, fsMax), 4) : fx(fsMax, 4), Number.isFinite(z.hi) ? fx(z.hi - z.lo, 4) : '—', ok ? 'yes' : 'NO'];
      });
    r.tables.push({
      title: `Valid sample-rate ranges up to ${fx(fsMax, 0)} MHz (guarded band${usable.length > 30 ? ', lowest 30' : ''})`,
      columns: ['Zone n', 'Spectrum', 'fs from (MHz)', 'fs to (MHz)', 'Width (MHz)', 'Brute check'],
      rows,
    });

    if (!brute) r.warnings.push('The brute-force fold check failed at the chosen rate; please report this case.');
    if (guard < 5) r.warnings.push('With almost no guard band the chosen rate puts a band edge exactly on a multiple of fs/2: any clock drift or filter skirt aliases. Use at least 10–20 %.');
    if (Number.isFinite(tolPpm) && tolPpm < 100) r.warnings.push(`The zone is only ${fx(tolPpm, 0)} ppm wide: a cheap crystal (±50–100 ppm) may push the rate out of it.`);
    if (jSnr < q - 3) r.warnings.push(`Jitter, not resolution, limits the SNR at ${fx(fh, 1)} MHz: the extra ADC bits are wasted unless the clock improves (need ${fx((10 ** (-q / 20) / (2 * Math.PI * fh * 1e6)) * 1e12, 3)} ps for the full ${bits}-bit SNR).`);
    r.warnings.push('Every other signal in all the zones folds on top of the band too: the analogue band-pass filter must remove them.');
    r.outputs = { fsMHz: fs, zone: n, snrDb: snr };
    r.data = { zones, usable, chosen: { fs, n, landing: land, bruteValid: brute }, snr: { quantisation: q, jitter: jSnr, combined: snr } };
    return r;
  },
  method: [
    'A band from f_L to f_H (width B) sampled at fs is copied to every frequency |f − k·fs|. It survives undistorted only if it fits wholly inside one Nyquist zone [(n − 1)fs/2, n·fs/2], which gives Vaughan, Scott and White\'s condition 2f_H/n ≤ fs ≤ 2f_L/(n − 1) for an integer n from 1 to ⌊f_H/B⌋. Plotted as fs/B against f_H/B these ranges form the familiar wedges; the lowest possible rate is 2B, reached only when the band sits exactly on zone edges.',
    'Real filters need room, so the plan widens the band by the guard percentage (half on each side) and picks the lowest rate that keeps the widened band inside a zone: fs = 2f_H′/n for the largest usable n. In an odd zone the band arrives upright at f − (n − 1)fs/2; in an even zone it is mirrored to n·fs/2 − f.',
    'An independent brute-force check folds 2001 frequencies spread across the band into 0 … fs/2 and confirms the result is strictly monotone (one-to-one), so no part of the band lands on another. The tests compare this check with the zone formula on hundreds of random cases.',
    'ADC noise: an ideal N-bit converter with a full-scale sine reaches 6.02N + 1.76 dB. Sampling-clock jitter σ_j turns into phase noise that grows with input frequency, SNR_j = −20 log₁₀(2π f_in σ_j). The two add as powers. Undersampling at high frequency is usually jitter-limited.',
  ],
  limits: [
    'Assumes ideal brick-wall placement beyond the guard band; the actual filter roll-off decides how much guard is needed.',
    'SNR ignores ADC thermal noise, DNL and spurs (SFDR); use the datasheet SNR when it is lower.',
    'The analog input bandwidth of the ADC must reach f_H; many converters roll off well before high zones.',
  ],
  references: [
    'R. G. Vaughan, N. L. Scott, D. R. White, "The theory of bandpass sampling", IEEE Trans. Signal Processing 39(9), 1973–1984, 1991.',
    'R. G. Lyons, Understanding Digital Signal Processing, 3rd ed., Prentice Hall 2011, §2.3.',
    'W. Kester (ed.), The Data Conversion Handbook, Analog Devices / Newnes 2005, ch. 2.',
  ],
};
