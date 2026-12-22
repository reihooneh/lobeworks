// Tool: LC ladder filter designer (low-pass, high-pass, band-pass).
//
// The design follows the insertion-loss method: lowpass prototype g-values
// (Butterworth closed form or the Chebyshev recursion of Matthaei, Young and
// Jones), impedance and frequency scaling, and the LP→HP and LP→BP
// transformations. The ladder always starts with a shunt element (shunt C in
// the lowpass). The realised ladder — with parts rounded to E12/E24 values and
// lossy inductors — is analysed by cascading ABCD matrices, and a seeded Monte
// Carlo of part tolerances gives the spread of S21 and the yield.
import { num, str } from '../core/validate.js';
import { Rng } from '../core/rng.js';
import { fx, logspace, metric, nearestE, si } from './common.js';
import { emptyResult, type ToolDef } from './types.js';

export type FilterType = 'lp' | 'hp' | 'bp';
export type Response = 'butterworth' | 'chebyshev';

/** Butterworth prototype g0 … g_{N+1} (g0 = g_{N+1} = 1). */
export function butterworthG(n: number): number[] {
  const g = [1];
  for (let k = 1; k <= n; k++) g.push(2 * Math.sin(((2 * k - 1) * Math.PI) / (2 * n)));
  g.push(1);
  return g;
}

/** Chebyshev (equal-ripple) prototype g0 … g_{N+1}, Matthaei §4.05 / Pozar §8.3. */
export function chebyshevG(n: number, rippleDb: number): number[] {
  const beta = Math.log(1 / Math.tanh(rippleDb / (40 / Math.LN10)));
  const gam = Math.sinh(beta / (2 * n));
  const a = (k: number): number => Math.sin(((2 * k - 1) * Math.PI) / (2 * n));
  const b = (k: number): number => gam * gam + Math.sin((k * Math.PI) / n) ** 2;
  const g = [1, (2 * a(1)) / gam];
  for (let k = 2; k <= n; k++) g.push((4 * a(k - 1) * a(k)) / (b(k - 1) * g[k - 1]!));
  g.push(n % 2 ? 1 : 1 / Math.tanh(beta / 4) ** 2);
  return g;
}

export const prototypeG = (resp: Response, n: number, ripple: number): number[] => (resp === 'chebyshev' ? chebyshevG(n, ripple) : butterworthG(n));

/** Ideal prototype attenuation (dB) at normalised frequency Ω ≥ 0. */
export function prototypeLossDb(resp: Response, n: number, ripple: number, om: number): number {
  if (resp === 'butterworth') return 10 * Math.log10(1 + om ** (2 * n));
  const eps2 = 10 ** (ripple / 10) - 1;
  const t = om <= 1 ? Math.cos(n * Math.acos(om)) : Math.cosh(n * Math.acosh(om));
  return 10 * Math.log10(1 + eps2 * t * t);
}

export type Form = 'L' | 'C' | 'LCpar' | 'LCser';
export interface Part {
  ref: string;
  shunt: boolean;
  form: Form;
  L: number; // H (0 if none)
  C: number; // F (0 if none)
}

/**
 * Scale one prototype element g_k (k is 1-based; odd k is a shunt element in a shunt-first ladder).
 * fc is the cutoff (LP/HP) or the centre frequency f0 (BP), in Hz; delta is the fractional bandwidth for BP.
 */
export function scaleElement(type: FilterType, g: number, shunt: boolean, fc: number, z0: number, delta = 0): Omit<Part, 'ref'> {
  const w = 2 * Math.PI * fc;
  if (type === 'lp') return shunt ? { shunt, form: 'C', L: 0, C: g / (w * z0) } : { shunt, form: 'L', L: (g * z0) / w, C: 0 };
  if (type === 'hp') return shunt ? { shunt, form: 'L', L: z0 / (w * g), C: 0 } : { shunt, form: 'C', L: 0, C: 1 / (w * g * z0) };
  // Band-pass: shunt C → parallel LC tank, series L → series LC.
  if (shunt) return { shunt, form: 'LCpar', L: (delta * z0) / (w * g), C: g / (delta * w * z0) };
  return { shunt, form: 'LCser', L: (g * z0) / (delta * w), C: delta / (w * g * z0) };
}

export function designLadder(type: FilterType, g: number[], fc: number, z0: number, delta = 0): Part[] {
  const n = g.length - 2;
  const parts: Part[] = [];
  for (let k = 1; k <= n; k++) {
    const shunt = k % 2 === 1;
    const p = scaleElement(type, g[k]!, shunt, fc, z0, delta);
    parts.push({ ref: `${shunt ? 'shunt' : 'series'} ${k}`, ...p });
  }
  return parts;
}

/** S21 and S11 (dB) of a ladder between source rs and load rl at fHz; inductors have unloaded Q qL. */
export function ladderResponse(parts: Part[], fHz: number, rs: number, rl: number, qL = Infinity): { s21: number; s11: number } {
  const w = 2 * Math.PI * fHz;
  // ABCD as split re/im
  let Ar = 1, Ai = 0, Br = 0, Bi = 0, Cr = 0, Ci = 0, Dr = 1, Di = 0;
  for (const p of parts) {
    const zlr = Number.isFinite(qL) ? (w * p.L) / qL : 0;
    const zli = w * p.L;
    let xr: number, xi: number; // Z for a series element, Y for a shunt element
    if (p.form === 'L') {
      if (p.shunt) { const d = zlr * zlr + zli * zli; xr = zlr / d; xi = -zli / d; } else { xr = zlr; xi = zli; }
    } else if (p.form === 'C') {
      if (p.shunt) { xr = 0; xi = w * p.C; } else { xr = 0; xi = -1 / (w * p.C); }
    } else if (p.form === 'LCser') {
      const zr = zlr, zi = zli - 1 / (w * p.C);
      if (p.shunt) { const d = zr * zr + zi * zi; xr = zr / d; xi = -zi / d; } else { xr = zr; xi = zi; }
    } else {
      const d0 = zlr * zlr + zli * zli;
      const yr = zlr / d0, yi = -zli / d0 + w * p.C;
      if (p.shunt) { xr = yr; xi = yi; } else { const d = yr * yr + yi * yi; xr = yr / d; xi = -yi / d; }
    }
    if (p.shunt) {
      // [A B; C D]·[1 0; Y 1] = [A + B·Y, B; C + D·Y, D]
      const nAr = Ar + Br * xr - Bi * xi, nAi = Ai + Br * xi + Bi * xr;
      const nCr = Cr + Dr * xr - Di * xi, nCi = Ci + Dr * xi + Di * xr;
      Ar = nAr; Ai = nAi; Cr = nCr; Ci = nCi;
    } else {
      // [A B; C D]·[1 Z; 0 1] = [A, A·Z + B; C, C·Z + D]
      const nBr = Br + Ar * xr - Ai * xi, nBi = Bi + Ar * xi + Ai * xr;
      const nDr = Dr + Cr * xr - Ci * xi, nDi = Di + Cr * xi + Ci * xr;
      Br = nBr; Bi = nBi; Dr = nDr; Di = nDi;
    }
  }
  const denR = Ar * rl + Br + Cr * rs * rl + Dr * rs;
  const denI = Ai * rl + Bi + Ci * rs * rl + Di * rs;
  const s21 = (2 * Math.sqrt(rs * rl)) / Math.hypot(denR, denI);
  // Zin = (A·RL + B)/(C·RL + D)
  const nr = Ar * rl + Br, ni = Ai * rl + Bi;
  const dr = Cr * rl + Dr, di = Ci * rl + Di;
  const dd = dr * dr + di * di;
  const zr = (nr * dr + ni * di) / dd, zi = (ni * dr - nr * di) / dd;
  const gm = Math.hypot(zr - rs, zi) / Math.hypot(zr + rs, zi);
  return { s21: 20 * Math.log10(Math.max(s21, 1e-15)), s11: 20 * Math.log10(Math.max(gm, 1e-15)) };
}

/** Normalised lowpass frequency Ω for an actual frequency f (all in the same unit). */
export function omegaOf(type: FilterType, f: number, fc: number, delta: number): number {
  if (type === 'lp') return f / fc;
  if (type === 'hp') return fc / f;
  return Math.abs(f / fc - fc / f) / delta;
}

const percentile = (sorted: Float64Array, p: number): number => {
  const i = (sorted.length - 1) * p;
  const lo = Math.floor(i);
  const hi = Math.min(sorted.length - 1, lo + 1);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (i - lo);
};

export interface MonteCarlo {
  p5: number[];
  p50: number[];
  p95: number[];
  stopAtt: number[]; // per run, dB attenuation at the stop frequency
  passWorst: number[]; // per run, worst passband loss
  yield: number;
}

/**
 * Seeded Monte Carlo of part tolerances: every L and C is multiplied by (1 + t·u), u uniform in [−1, 1].
 * Returns percentile curves of S21 over `freqs`, plus per-run stop attenuation and worst inner-passband loss.
 */
export function monteCarlo(
  parts: Part[], freqs: number[], passIdx: number[], fStop: number, rs: number, rl: number, qL: number,
  tolPct: number, runs: number, seed: number, stopReq: number, passLimit: number,
): MonteCarlo {
  const rng = new Rng(seed);
  const nf = freqs.length;
  const grid = new Float64Array(runs * nf);
  const stopAtt: number[] = [];
  const passWorst: number[] = [];
  let ok = 0;
  const t = tolPct / 100;
  for (let r = 0; r < runs; r++) {
    const pr = parts.map((p) => ({ ...p, L: p.L * (1 + t * (2 * rng.next() - 1)), C: p.C * (1 + t * (2 * rng.next() - 1)) }));
    for (let i = 0; i < nf; i++) grid[i * runs + r] = ladderResponse(pr, freqs[i]!, rs, rl, qL).s21;
    const sa = -ladderResponse(pr, fStop, rs, rl, qL).s21;
    let pw = 0;
    for (const i of passIdx) pw = Math.max(pw, -grid[i * runs + r]!);
    stopAtt.push(sa);
    passWorst.push(pw);
    if (sa >= stopReq && pw <= passLimit) ok++;
  }
  const p5: number[] = [], p50: number[] = [], p95: number[] = [];
  for (let i = 0; i < nf; i++) {
    const col = grid.slice(i * runs, (i + 1) * runs).sort();
    p5.push(percentile(col, 0.05));
    p50.push(percentile(col, 0.5));
    p95.push(percentile(col, 0.95));
  }
  return { p5, p50, p95, stopAtt, passWorst, yield: ok / runs };
}

const TYPE_NAME: Record<FilterType, string> = { lp: 'low-pass', hp: 'high-pass', bp: 'band-pass' };

export const filterTool: ToolDef = {
  id: 'filter',
  title: 'LC filter designer',
  category: 'circuits',
  problem: 'Design a low-pass, high-pass or band-pass filter that keeps out a neighbouring signal, using parts you can buy.',
  technique: 'Lowpass prototype g-values, frequency transformation, ABCD sweep and tolerance Monte Carlo',
  keywords: ['filter', 'butterworth', 'chebyshev', 'low pass', 'high pass', 'band pass', 'lc', 'ladder', 'harmonic', 'e24', 'tolerance', 'insertion loss'],
  fields: [
    { kind: 'select', key: 'type', label: 'Filter type', options: [{ value: 'lp', label: 'Low-pass' }, { value: 'hp', label: 'High-pass' }, { value: 'bp', label: 'Band-pass' }], default: 'lp' },
    { kind: 'select', key: 'response', label: 'Response', options: [{ value: 'butterworth', label: 'Butterworth (maximally flat)' }, { value: 'chebyshev', label: 'Chebyshev (equal ripple)' }], default: 'chebyshev' },
    { kind: 'number', key: 'order', label: 'Order (number of reactive elements)', min: 1, max: 9, integer: true, default: 5 },
    { kind: 'number', key: 'ripple', label: 'Passband ripple (Chebyshev)', unit: 'dB', min: 0.01, max: 3, step: 0.01, default: 0.1 },
    { kind: 'number', key: 'fc', label: 'Cutoff, or centre frequency for band-pass', unit: 'MHz', min: 0.01, max: 2000, step: 0.001, default: 32, help: 'Low/high-pass: the ripple edge (Chebyshev) or −3 dB point (Butterworth). Band-pass: the geometric centre.' },
    { kind: 'number', key: 'bw', label: 'Bandwidth (band-pass only)', unit: 'MHz', min: 0.001, max: 2000, step: 0.001, default: 2, help: 'Between the ripple (or −3 dB) edges.' },
    { kind: 'number', key: 'z0', label: 'System impedance', unit: 'Ω', min: 1, max: 1000, default: 50 },
    { kind: 'number', key: 'qL', label: 'Inductor unloaded Q', min: 10, max: 1000, default: 150, help: 'Capacitors are taken as lossless.' },
    { kind: 'select', key: 'series', label: 'Preferred values', options: [{ value: 'E12', label: 'E12 (10 %)' }, { value: 'E24', label: 'E24 (5 %)' }], default: 'E24' },
    { kind: 'number', key: 'tol', label: 'Part tolerance', unit: '±%', min: 0, max: 20, step: 0.1, default: 5 },
    { kind: 'number', key: 'stopF', label: 'Frequency to reject', unit: 'MHz', min: 0.001, max: 10000, step: 0.001, default: 56 },
    { kind: 'number', key: 'stopAtt', label: 'Rejection needed there', unit: 'dB', min: 3, max: 120, default: 40 },
    { kind: 'number', key: 'seed', label: 'Monte Carlo seed', min: 1, max: 999999, integer: true, default: 1 },
  ],
  presets: [
    { name: 'Harmonic filter for a 20 m transmitter (2nd harmonic 28 MHz)', values: { type: 'lp', response: 'chebyshev', order: 7, ripple: 0.1, fc: 15.5, bw: 2, z0: 50, qL: 150, series: 'E24', tol: 5, stopF: 28.2, stopAtt: 40, seed: 1 } },
    { name: 'Pozar Example 8.3: 2 GHz maximally flat LPF', values: { type: 'lp', response: 'butterworth', order: 5, ripple: 0.5, fc: 2000, bw: 100, z0: 50, qL: 1000, series: 'E24', tol: 2, stopF: 3000, stopAtt: 15, seed: 1 } },
    { name: 'High-pass to block AM broadcast before a 40 m–10 m receiver', values: { type: 'hp', response: 'chebyshev', order: 7, ripple: 0.2, fc: 3.0, bw: 1, z0: 50, qL: 100, series: 'E12', tol: 5, stopF: 1.6, stopAtt: 40, seed: 1 } },
    { name: '2 m band-pass to reject a 160 MHz pager', values: { type: 'bp', response: 'chebyshev', order: 5, ripple: 0.1, fc: 145, bw: 12, z0: 50, qL: 200, series: 'E24', tol: 2, stopF: 160, stopAtt: 30, seed: 1 } },
    { name: 'Anti-alias low-pass for a 10.7 MHz IF', values: { type: 'lp', response: 'butterworth', order: 7, ripple: 0.5, fc: 12, bw: 1, z0: 50, qL: 80, series: 'E12', tol: 5, stopF: 25, stopAtt: 40, seed: 7 } },
  ],
  run(inp) {
    const r = emptyResult();
    const type = str(inp, 'type') as FilterType;
    const resp = str(inp, 'response') as Response;
    const n = num(inp, 'order');
    const ripple = num(inp, 'ripple');
    const fcM = num(inp, 'fc');
    const bwM = num(inp, 'bw');
    const z0 = num(inp, 'z0');
    const qL = num(inp, 'qL');
    const series = str(inp, 'series') as 'E12' | 'E24';
    const tol = num(inp, 'tol');
    const stopM = num(inp, 'stopF');
    const stopReq = num(inp, 'stopAtt');
    const seed = num(inp, 'seed');
    const fc = fcM * 1e6;
    const delta = type === 'bp' ? bwM / fcM : 0;
    if (type === 'bp' && delta > 1.5) throw new Error(`A ${fx(bwM, 3)} MHz bandwidth around ${fx(fcM, 3)} MHz is too wide for a band-pass ladder (over 150 %): use a low-pass and a high-pass in cascade.`);
    if (type === 'bp' && delta < 0.002) throw new Error(`A ${fx(delta * 100, 3)} % bandwidth needs crystal or cavity filters; an LC ladder cannot be built with it.`);
    const fLo = type === 'bp' ? fcM * (Math.sqrt(1 + (delta / 2) ** 2) - delta / 2) : fcM;
    const fHi = type === 'bp' ? fcM * (Math.sqrt(1 + (delta / 2) ** 2) + delta / 2) : fcM;
    const inPass = type === 'lp' ? stopM <= fcM : type === 'hp' ? stopM >= fcM : stopM >= fLo && stopM <= fHi;
    if (inPass) throw new Error(`The frequency to reject (${fx(stopM, 3)} MHz) is inside the passband of this ${TYPE_NAME[type]} filter: move it into the stopband.`);

    const g = prototypeG(resp, n, ripple);
    const gLoad = g[n + 1]!;
    // g_{N+1} is a load resistance after a shunt element, a load conductance after a series element.
    const rl = n % 2 ? z0 * gLoad : z0 / gLoad;
    const ideal = designLadder(type, g, fc, z0, delta);
    const real: Part[] = ideal.map((p) => ({ ...p, L: p.L ? nearestE(p.L, series) : 0, C: p.C ? nearestE(p.C, series) : 0 }));

    // Order needed for the stop spec (ideal prototype)
    const omS = omegaOf(type, stopM, fcM, delta);
    let need = 0;
    for (let k = 1; k <= 15; k++) if (prototypeLossDb(resp, k, ripple, omS) >= stopReq) { need = k; break; }

    // Frequency grid
    let f1: number, f2: number;
    if (type === 'lp') { f1 = fcM / 10; f2 = Math.max(3 * fcM, 1.3 * stopM); }
    else if (type === 'hp') { f1 = Math.min(fcM / 3, stopM / 1.3); f2 = 10 * fcM; }
    else { const k = Math.max(1 + 3 * delta, 1.3 * Math.max(stopM / fcM, fcM / stopM)); f1 = fcM / k; f2 = fcM * k; }
    const freqs = logspace(f1, f2, 241);
    const fRef = type === 'lp' ? fcM / 2 : type === 'hp' ? 2 * fcM : fcM;
    // inner passband used for the yield check
    const passIdx = freqs.map((f, i) => ((type === 'lp' && f <= 0.8 * fcM) || (type === 'hp' && f >= 1.25 * fcM) || (type === 'bp' && Math.abs(f - fcM) <= 0.4 * bwM) ? i : -1)).filter((i) => i >= 0);
    if (!passIdx.length) passIdx.push(freqs.reduce((b, f, i) => (Math.abs(Math.log(f / fRef)) < Math.abs(Math.log(freqs[b]! / fRef)) ? i : b), 0));

    const resIdeal = freqs.map((f) => ladderResponse(ideal, f * 1e6, z0, rl));
    const resReal = freqs.map((f) => ladderResponse(real, f * 1e6, z0, rl, qL));
    const ilRef = -ladderResponse(real, fRef * 1e6, z0, rl, qL).s21;
    const ilRefIdeal = -ladderResponse(ideal, fRef * 1e6, z0, rl).s21;
    const stopDb = -ladderResponse(real, stopM * 1e6, z0, rl, qL).s21;
    const stopIdeal = -ladderResponse(ideal, stopM * 1e6, z0, rl).s21;
    const passNomWorst = Math.max(...passIdx.map((i) => -resReal[i]!.s21));
    const rlWorst = Math.max(...passIdx.map((i) => resReal[i]!.s11));
    const passLimit = passNomWorst + 1;

    const RUNS = 500;
    const mc = monteCarlo(real, freqs.map((f) => f * 1e6), passIdx, stopM * 1e6, z0, rl, qL, tol, RUNS, seed, stopReq, passLimit);
    const sortedStop = Float64Array.from(mc.stopAtt).sort();
    const stop5 = percentile(sortedStop, 0.05);

    r.metrics.push(
      metric('Insertion loss in passband', ilRef, 'dB', `at ${fx(fRef, 3)} MHz with E-series parts and Q ${qL}`),
      metric(`Rejection at ${fx(stopM, 3)} MHz`, stopDb, 'dB', stopDb >= stopReq ? `meets ${stopReq} dB` : `short of ${stopReq} dB`, 1),
      metric('Order used / needed', `${n} / ${need || '>15'}`, '', need && n >= need ? 'enough elements' : 'add elements'),
      metric('Yield against the spec', mc.yield * 100, '%', `${RUNS} runs at ±${tol} %`, 1),
      metric('Worst passband return loss', -rlWorst, 'dB', '', 1),
      metric('Rejection, 5th percentile', stop5, 'dB', 'what 95 % of builds beat', 1),
    );
    if (type === 'bp') r.metrics.push(metric('Band edges', `${fx(fLo, 3)} – ${fx(fHi, 3)}`, 'MHz'));

    const gStr = g.slice(1, n + 1).map((v) => fx(v, 4)).join(', ');
    const p0 = ideal[0]!;
    r.steps.push(
      resp === 'butterworth'
        ? `Butterworth prototype, N = ${n}: g_k = 2 sin((2k−1)π/2N) gives g1…g${n} = ${gStr}, g${n + 1} = 1.`
        : `Chebyshev prototype, ${ripple} dB ripple, N = ${n}: β = ln coth(${ripple}/17.37) = ${fx(Math.log(1 / Math.tanh(ripple / (40 / Math.LN10))), 4)}, γ = sinh(β/2N) = ${fx(Math.sinh(Math.log(1 / Math.tanh(ripple / (40 / Math.LN10))) / (2 * n)), 4)}; the recursion gives g1…g${n} = ${gStr}, g${n + 1} = ${fx(gLoad, 4)}.`,
      `The stop frequency ${fx(stopM, 3)} MHz maps to normalised Ω = ${fx(omS, 3)}; the prototype loss there is ${fx(prototypeLossDb(resp, n, ripple, omS), 1)} dB at N = ${n}, and N = ${need || '>15'} is the smallest order reaching ${stopReq} dB.`,
      type === 'lp'
        ? `Scaled to ${z0} Ω and ${fx(fcM, 3)} MHz: shunt C = g/(2πf_c·Z0), series L = g·Z0/(2πf_c). First element C1 = ${fx(p0.C * 1e12, 2)} pF.`
        : type === 'hp'
          ? `LP→HP: each shunt C becomes a shunt L = Z0/(2πf_c·g), each series L a series C = 1/(2πf_c·g·Z0). First element L1 = ${fx(p0.L * 1e9, 1)} nH.`
          : `LP→BP with Δ = ${fx(bwM, 3)}/${fx(fcM, 3)} = ${fx(delta, 4)}: shunt C → parallel tank (C = g/(Δω0Z0), L = ΔZ0/(ω0g)), series L → series LC (L = gZ0/(Δω0), C = Δ/(ω0gZ0)). First tank ${si(p0.L, 'H')} ∥ ${si(p0.C, 'F')}.`,
      `Rounded every part to the nearest ${series} value; the largest change is ${fx(Math.max(...ideal.flatMap((p, i) => [p.L ? Math.abs(real[i]!.L / p.L - 1) : 0, p.C ? Math.abs(real[i]!.C / p.C - 1) : 0])) * 100, 1)} %.`,
      `ABCD cascade from a ${z0} Ω source into ${fx(rl, 2)} Ω: S21 = 2√(RsRL)/(A·RL + B + C·RsRL + D·Rs). Ideal parts give ${fx(ilRefIdeal, 3)} dB loss at ${fx(fRef, 3)} MHz and ${fx(stopIdeal, 1)} dB at ${fx(stopM, 3)} MHz; rounded parts with Q ${qL} give ${fx(ilRef, 3)} dB and ${fx(stopDb, 1)} dB.`,
      `Monte Carlo, ${RUNS} builds with every part drawn uniformly within ±${tol} % (seed ${seed}): rejection at ${fx(stopM, 3)} MHz spans ${fx(stop5, 1)} to ${fx(percentile(sortedStop, 0.95), 1)} dB (5th–95th percentile); ${fx(mc.yield * 100, 1)} % meet ≥ ${stopReq} dB rejection and passband loss within ${fx(passLimit, 2)} dB.`,
    );

    r.charts.push(
      {
        kind: 'xy', title: 'Insertion and return loss', xLabel: 'Frequency (MHz)', yLabel: 'dB', xLog: true, yMin: -Math.min(120, Math.max(60, stopReq + 20)), yMax: 2,
        series: [
          { name: 'S21 (E-series parts, lossy L)', x: freqs, y: resReal.map((v) => v.s21), tone: 0 },
          { name: 'S21 (ideal)', x: freqs, y: resIdeal.map((v) => v.s21), style: 'dash', tone: 0 },
          { name: 'S11', x: freqs, y: resReal.map((v) => v.s11), tone: 1 },
        ],
        markers: [{ x: stopM, label: 'reject' }, ...(type === 'bp' ? [{ x: fLo, label: 'f1' }, { x: fHi, label: 'f2' }] : [{ x: fcM, label: 'fc' }])],
        hlines: [{ y: -stopReq, label: `−${stopReq} dB` }],
      },
      {
        kind: 'xy', title: `S21 spread over ${RUNS} builds (±${tol} %)`, xLabel: 'Frequency (MHz)', yLabel: 'S21 (dB)', xLog: true, yMin: -Math.min(120, Math.max(60, stopReq + 20)), yMax: 2,
        series: [
          { name: '95th percentile', x: freqs, y: mc.p95, style: 'area', tone: 2 },
          { name: '5th percentile', x: freqs, y: mc.p5, style: 'area', tone: 3 },
          { name: 'median', x: freqs, y: mc.p50, tone: 0 },
        ],
        markers: [{ x: stopM, label: 'reject' }],
        hlines: [{ y: -stopReq, label: 'spec' }],
      },
      { kind: 'bar', title: 'Prototype element values g1…gN', yLabel: 'g', bars: g.slice(1, n + 1).map((v, i) => ({ label: `g${i + 1}`, value: Number(v.toFixed(4)), tone: i % 2 })) },
      {
        kind: 'bar', title: `${series} rounding error per part`, yLabel: '%',
        bars: real.flatMap((p, i) => [
          ...(p.L ? [{ label: `L${i + 1}`, value: Number(((p.L / ideal[i]!.L - 1) * 100).toFixed(2)), tone: 0 }] : []),
          ...(p.C ? [{ label: `C${i + 1}`, value: Number(((p.C / ideal[i]!.C - 1) * 100).toFixed(2)), tone: 1 }] : []),
        ]),
      },
    );

    const formName: Record<Form, string> = { L: 'inductor', C: 'capacitor', LCpar: 'parallel LC', LCser: 'series LC' };
    r.tables.push({
      title: `Parts list (source → load, ${z0} Ω)`,
      columns: ['#', 'Position', 'Type', 'Part', 'Exact', `${series} value`],
      rows: ideal.flatMap((p, i) => {
        const rows: (string | number)[][] = [];
        if (p.L) rows.push([i + 1, p.shunt ? 'shunt' : 'series', formName[p.form], `L${i + 1}`, si(p.L, 'H'), si(real[i]!.L, 'H')]);
        if (p.C) rows.push([i + 1, p.shunt ? 'shunt' : 'series', formName[p.form], `C${i + 1}`, si(p.C, 'F'), si(real[i]!.C, 'F')]);
        return rows;
      }),
    });

    if (need === 0 || n < need) r.warnings.push(`Order ${n} cannot give ${stopReq} dB at ${fx(stopM, 3)} MHz even with perfect parts${need ? `: use order ${need} or more` : ''}.`);
    if (resp === 'chebyshev' && n % 2 === 0) r.warnings.push(`Even-order Chebyshev filters need a ${fx(rl, 1)} Ω load (Z0/g${n + 1}, g${n + 1} = ${fx(gLoad, 3)}); the analysis uses it. Choose an odd order to keep ${z0} Ω at both ends.`);
    if (mc.yield < 0.9) r.warnings.push(`Only ${fx(mc.yield * 100, 0)} % of builds meet the spec: add an element, tighten the tolerance, or plan to tune.`);
    const allL = real.filter((p) => p.L).map((p) => p.L);
    const allC = real.filter((p) => p.C).map((p) => p.C);
    if (allC.some((v) => v < 1e-12)) r.warnings.push('Some capacitors are below 1 pF: stray capacitance will dominate. Raise the impedance level or use a different topology.');
    if (allL.some((v) => v < 5e-9)) r.warnings.push('Some inductors are below 5 nH, comparable to lead and track inductance.');
    if (type === 'bp' && delta < 0.05) r.warnings.push(`At ${fx(delta * 100, 1)} % bandwidth the part values spread widely and inductor loss matters; coupled-resonator designs are easier to build.`);
    if (fcM > 500) r.warnings.push('Above about 500 MHz lumped parts have significant parasitics; consider a distributed (stepped-impedance or stub) realisation.');

    const il = Math.max(0, ilRef);
    r.outputs = { ilDb: il, stopDb, order: n, yieldPct: mc.yield * 100, fcMHz: fcM };
    r.data = { g, ideal, rounded: real, loadOhm: rl, sweep: freqs.map((f, i) => ({ f, s21: resReal[i]!.s21, s11: resReal[i]!.s11, s21Ideal: resIdeal[i]!.s21, p5: mc.p5[i], p95: mc.p95[i] })), yield: mc.yield };
    return r;
  },
  method: [
    'A lowpass prototype is a ladder of alternating shunt capacitors and series inductors normalised to 1 Ω and 1 rad/s. Its element values g_k fix the response. Butterworth (maximally flat): g_k = 2 sin((2k−1)π/2N). Chebyshev (equal ripple L_r dB): β = ln coth(L_r/17.37), γ = sinh(β/2N), a_k = sin((2k−1)π/2N), b_k = γ² + sin²(kπ/N), g1 = 2a1/γ, g_k = 4a_{k−1}a_k/(b_{k−1}g_{k−1}); the load is g_{N+1} = 1 for odd N and coth²(β/4) for even N.',
    'Impedance and frequency scaling turn g into parts: low-pass C = g/(ω_c Z0), L = gZ0/ω_c. The high-pass swaps each C for an L = Z0/(ω_c g) and each L for a C = 1/(ω_c g Z0). The band-pass, with fractional bandwidth Δ = (ω2 − ω1)/ω0, replaces each shunt C by a parallel tank and each series L by a series resonator, all tuned to ω0. The number of elements needed comes from the prototype loss 10 log(1 + Ω^2N) or 10 log(1 + ε²T_N²(Ω)) at the stop frequency mapped to Ω.',
    'The realised ladder, with every part rounded to an E12/E24 value and inductors given a finite Q (series resistance ωL/Q), is analysed exactly by multiplying the 2×2 ABCD matrices of its branches at each frequency. S21 = 2√(R_s R_L)/(A R_L + B + C R_s R_L + D R_s) and S11 follows from the input impedance (A R_L + B)/(C R_L + D).',
    'The Monte Carlo draws each L and C uniformly within ± the stated tolerance, 500 times, from a seeded generator so the result is repeatable. A build passes if its rejection at the stop frequency meets the spec and its worst loss in the inner passband (below 0.8 f_c, above 1.25 f_c, or within ±0.4 BW of f0) is no more than 1 dB worse than the nominal design.',
  ],
  limits: [
    'Parts are ideal apart from inductor series loss: no self-resonance, capacitor ESR, pad capacitance or coupling between coils.',
    'Uniform tolerance within ± the stated value is a pessimistic model of real part distributions; tuned coils do far better.',
    'Insertion loss for low-pass and high-pass is reported at f_c/2 and 2f_c, inside the passband; for band-pass at the centre.',
    'Bessel and elliptic responses are not included.',
  ],
  references: [
    'D. M. Pozar, Microwave Engineering, 4th ed., Wiley 2012, §8.3–8.4 (Tables 8.3, 8.4; Examples 8.3, 8.4).',
    'G. L. Matthaei, L. Young, E. M. T. Jones, Microwave Filters, Impedance-Matching Networks, and Coupling Structures, Artech House 1980, §4.05.',
    'A. I. Zverev, Handbook of Filter Synthesis, Wiley 1967.',
  ],
  chains: [
    {
      to: 'cascade',
      label: 'Put this filter in front of a receiver chain',
      map: (o) => {
        const il = Math.min(40, Math.max(0, Number(o.ilDb!.toFixed(2))));
        return { stages: [[-il, il, 60], [20, 1.5, 30], [-7, 7, 25], [30, 4, 35]], bw: 12, snrMin: 10 };
      },
    },
  ],
};
