// Tool: bit error rate explorer (theory + seeded Monte Carlo).
import { num, str } from '../core/validate.js';
import { qfunc } from '../core/special.js';
import { brent } from '../core/optimise.js';
import { Rng, wilson } from '../core/rng.js';
import { fx, linspace, metric } from './common.js';
import { emptyResult, type ToolDef, type Series } from './types.js';

export type ModId = 'bpsk' | 'qpsk' | 'qam16' | 'qam64' | 'fsk2nc';
export type Channel = 'awgn' | 'rayleigh';

interface Scheme {
  id: ModId;
  label: string;
  levels: number; // PAM levels per dimension (0 for FSK)
  dims: number; // 1 = real, 2 = I/Q
  bitsPerSym: number;
  eta: number; // spectral efficiency, bit/s/Hz (Nyquist bandwidth)
}

export const SCHEMES: Record<ModId, Scheme> = {
  bpsk: { id: 'bpsk', label: 'BPSK', levels: 2, dims: 1, bitsPerSym: 1, eta: 1 },
  qpsk: { id: 'qpsk', label: 'QPSK', levels: 2, dims: 2, bitsPerSym: 2, eta: 2 },
  qam16: { id: 'qam16', label: '16-QAM', levels: 4, dims: 2, bitsPerSym: 4, eta: 4 },
  qam64: { id: 'qam64', label: '64-QAM', levels: 8, dims: 2, bitsPerSym: 6, eta: 6 },
  fsk2nc: { id: 'fsk2nc', label: 'BFSK (noncoherent)', levels: 0, dims: 0, bitsPerSym: 1, eta: 0.5 },
};
const IDS = Object.keys(SCHEMES) as ModId[];

const gray = (i: number): number => i ^ (i >> 1);
const popcount = (v: number): number => {
  let c = 0;
  while (v) {
    c += v & 1;
    v >>= 1;
  }
  return c;
};

/**
 * Exact bit error rate of Gray-coded L-PAM (levels ±1, ±3, …) written as
 * Σ w·Q(m/σ) with m > 0: every off-diagonal decision probability is a
 * difference of two Gaussian tails, collected by distance to the threshold.
 */
function pamTerms(L: number): { m: number; w: number }[] {
  const acc = new Map<number, number>();
  const add = (m: number, w: number): void => {
    acc.set(m, (acc.get(m) ?? 0) + w);
  };
  const bits = Math.log2(L);
  for (let i = 0; i < L; i++) {
    for (let j = 0; j < L; j++) {
      if (j === i) continue;
      const hd = popcount(gray(i) ^ gray(j));
      const d = 2 * Math.abs(j - i);
      const outer = j === 0 || j === L - 1; // decision region open toward infinity
      const w = hd / (L * bits);
      add(d - 1, w);
      if (!outer) add(d + 1, -w);
    }
  }
  return [...acc.entries()].map(([m, w]) => ({ m, w })).filter((t) => Math.abs(t.w) > 1e-15);
}
const TERMS = new Map<number, { m: number; w: number }[]>([2, 4, 8].map((L) => [L, pamTerms(L)]));

/** Energy per bit for the ±1, ±3 … constellation. */
const ebOf = (s: Scheme): number => (s.dims * (s.levels * s.levels - 1)) / 3 / s.bitsPerSym;

/** Theoretical bit error rate at linear Eb/N0 γ. */
export function berTheory(mod: ModId, gamma: number, ch: Channel = 'awgn'): number {
  const s = SCHEMES[mod];
  if (mod === 'fsk2nc') return ch === 'awgn' ? 0.5 * Math.exp(-gamma / 2) : 1 / (2 + gamma);
  const eb = ebOf(s);
  let p = 0;
  for (const t of TERMS.get(s.levels)!) {
    // Q(m/σ) with σ² = N0/2 = Eb/(2γ)  →  Q(√(cγ)), c = 2m²/Eb.
    const cg = ((2 * t.m * t.m) / eb) * gamma;
    p += t.w * (ch === 'awgn' ? qfunc(Math.sqrt(cg)) : 0.5 * (1 - Math.sqrt(cg / (2 + cg))));
  }
  return Math.max(p, 0);
}

/** Exact symbol error rate of square M-QAM (and BPSK/QPSK) in AWGN. */
export function serQam(mod: ModId, gamma: number): number {
  const s = SCHEMES[mod];
  if (mod === 'fsk2nc') return berTheory(mod, gamma);
  // Per-rail error probability 2(1 − 1/L)·Q(1/σ), with 1/σ² = 2γ/Eb = 3kγ/(M − 1) for square QAM.
  const pl = 2 * (1 - 1 / s.levels) * qfunc(Math.sqrt((2 * gamma) / ebOf(s)));
  return 1 - (1 - pl) ** s.dims;
}

/** Eb/N0 (dB) needed for a target BER, by Brent's method on log10 BER. */
export function requiredEbn0(mod: ModId, target: number, ch: Channel = 'awgn'): number {
  const g = (x: number): number => Math.log10(Math.max(berTheory(mod, 10 ** (x / 10), ch), 1e-300)) - Math.log10(target);
  const lo = -10;
  let hi = 0;
  while (g(hi) > 0 && hi < 150) hi += 5;
  if (g(lo) < 0) return lo;
  if (g(hi) > 0) throw new Error('Target BER not reachable below 150 dB Eb/N0.');
  return brent(g, lo, hi, 1e-9);
}

export interface McResult {
  errors: number;
  bits: number;
  ber: number;
  lo: number;
  hi: number;
  pts: { x: number; y: number }[];
}

/** Monte Carlo: random bits → Gray mapper → (fading) → AWGN → detector → count bit errors. */
export function simulate(mod: ModId, ebn0Db: number, nBits: number, ch: Channel, seed: number, keepPts = 0): McResult {
  const s = SCHEMES[mod];
  const rng = new Rng(seed);
  const gamma = 10 ** (ebn0Db / 10);
  const pts: { x: number; y: number }[] = [];
  let errors = 0;
  let bits = 0;
  const fade = (): [number, number] => (ch === 'rayleigh' ? [rng.normal() * Math.SQRT1_2, rng.normal() * Math.SQRT1_2] : [1, 0]);
  if (mod === 'fsk2nc') {
    const sigma = Math.sqrt(1 / (2 * gamma)); // Eb = 1, N0/2 per real component
    while (bits < nBits) {
      const [hr, hi] = fade();
      // Tone "1" carries the energy; tone "0" only noise. Which tone is sent does not matter by symmetry.
      const sent = rng.next() < 0.5 ? 1 : 0;
      const ar = hr + sigma * rng.normal();
      const ai = hi + sigma * rng.normal();
      const br = sigma * rng.normal();
      const bi = sigma * rng.normal();
      const eOn = ar * ar + ai * ai;
      const eOff = br * br + bi * bi;
      if (eOff > eOn) errors++;
      if (pts.length < keepPts) {
        const on = Math.sqrt(eOn);
        const off = Math.sqrt(eOff);
        pts.push(sent ? { x: off, y: on } : { x: on, y: off });
      }
      bits++;
    }
  } else {
    const L = s.levels;
    const lb = Math.log2(L);
    const sigma = Math.sqrt(ebOf(s) / (2 * gamma));
    const decide = (z: number): number => Math.min(L - 1, Math.max(0, Math.round((z + L - 1) / 2)));
    while (bits < nBits) {
      const iI = Math.floor(rng.next() * L);
      const iQ = s.dims === 2 ? Math.floor(rng.next() * L) : 0;
      const sI = 2 * iI - (L - 1);
      const sQ = s.dims === 2 ? 2 * iQ - (L - 1) : 0;
      const [hr, hi] = fade();
      // y = h·s + n, then coherent equalisation z = y/h (perfect channel knowledge).
      const yr = hr * sI - hi * sQ + sigma * rng.normal();
      const yi = hr * sQ + hi * sI + sigma * rng.normal();
      const h2 = hr * hr + hi * hi;
      const zr = (yr * hr + yi * hi) / h2;
      const zi = (yi * hr - yr * hi) / h2;
      errors += popcount(gray(iI) ^ gray(decide(zr)));
      if (s.dims === 2) errors += popcount(gray(iQ) ^ gray(decide(zi)));
      if (pts.length < keepPts) pts.push({ x: zr, y: zi });
      bits += s.bitsPerSym;
    }
  }
  const w = wilson(errors, bits);
  return { errors, bits, ber: errors / bits, lo: w.lo, hi: w.hi, pts };
}

export const shannonEbn0Db = (eta: number): number => 10 * Math.log10((2 ** eta - 1) / eta);

export const berTool: ToolDef = {
  id: 'ber',
  title: 'Bit error rate explorer',
  category: 'signals',
  problem: 'How many decibels does my modem need for a given error rate, and what does the choice of modulation cost?',
  technique: 'Exact Gray-coded BER in AWGN and Rayleigh fading, checked by seeded Monte Carlo with Wilson intervals; Brent root finding',
  keywords: ['ber', 'eb/n0', 'bpsk', 'qpsk', 'qam', 'fsk', 'awgn', 'rayleigh', 'fading', 'shannon', 'modulation', 'bit error rate', 'monte carlo'],
  fields: [
    { kind: 'number', key: 'ebn0', label: 'Eb/N0', unit: 'dB', help: 'Energy per bit over noise density at the demodulator.', min: -5, max: 30, step: 0.1, default: 9.6 },
    {
      kind: 'select',
      key: 'mod',
      label: 'Modulation',
      options: IDS.map((id) => ({ value: id, label: SCHEMES[id].label })),
      default: 'bpsk',
    },
    { kind: 'number', key: 'target', label: 'Target BER', min: 1e-9, max: 1e-1, step: 1e-9, default: 1e-6 },
    { kind: 'number', key: 'bits', label: 'Monte Carlo bits', help: 'Per simulated point. More bits, tighter intervals.', min: 1000, max: 200000, integer: true, default: 100000 },
    {
      kind: 'select',
      key: 'channel',
      label: 'Channel',
      options: [
        { value: 'awgn', label: 'AWGN (steady signal)' },
        { value: 'rayleigh', label: 'Rayleigh flat fading' },
      ],
      default: 'awgn',
    },
    { kind: 'number', key: 'seed', label: 'Random seed', min: 1, max: 999999, integer: true, default: 1 },
  ],
  presets: [
    { name: 'BPSK at 9.6 dB (the 10⁻⁵ classic)', values: { ebn0: 9.6, mod: 'bpsk', target: 1e-5, bits: 200000, channel: 'awgn', seed: 1 } },
    { name: '16-QAM at 10 dB', values: { ebn0: 10, mod: 'qam16', target: 1e-6, bits: 100000, channel: 'awgn', seed: 7 } },
    { name: '64-QAM Wi-Fi style link', values: { ebn0: 16, mod: 'qam64', target: 1e-5, bits: 120000, channel: 'awgn', seed: 3 } },
    { name: 'QPSK on a fading mobile channel', values: { ebn0: 20, mod: 'qpsk', target: 1e-3, bits: 100000, channel: 'rayleigh', seed: 11 } },
    { name: 'Noncoherent FSK telemetry', values: { ebn0: 12, mod: 'fsk2nc', target: 1e-4, bits: 100000, channel: 'awgn', seed: 5 } },
  ],
  run(inp) {
    const r = emptyResult();
    const e = num(inp, 'ebn0');
    const mod = str(inp, 'mod') as ModId;
    const target = num(inp, 'target');
    const nBits = num(inp, 'bits');
    const ch = str(inp, 'channel') as Channel;
    const seed = num(inp, 'seed');
    const s = SCHEMES[mod];
    const g = 10 ** (e / 10);
    const pb = berTheory(mod, g, ch);
    const req = requiredEbn0(mod, target, ch);
    const reqAll = IDS.map((id) => ({ id, db: requiredEbn0(id, target, ch) }));
    const mc = simulate(mod, e, nBits, ch, seed, 1500);
    const mcAll = IDS.map((id) => ({ id, ...simulate(id, e, nBits, ch, seed + 17 * (IDS.indexOf(id) + 1)) }));
    const inside = pb >= mc.lo && pb <= mc.hi;
    const ser = serQam(mod, g);
    const chName = ch === 'awgn' ? 'AWGN' : 'Rayleigh fading';

    r.metrics.push(
      metric(`BER, ${s.label}`, pb.toExponential(2), '', `${chName}, theory`),
      metric('Monte Carlo BER', mc.errors ? mc.ber.toExponential(2) : `< ${mc.hi.toExponential(1)}`, '', `${mc.errors} errors in ${mc.bits} bits; 95 % ${mc.lo.toExponential(1)}–${mc.hi.toExponential(1)}`),
      metric(`Eb/N0 for BER ${target.toExponential(0)}`, req, 'dB', `margin ${fx(e - req, 1)} dB at ${fx(e, 1)} dB`),
      metric('Required SNR (Nyquist bandwidth)', req + 10 * Math.log10(s.eta), 'dB', `SNR = Eb/N0 + 10 log₁₀ ${s.eta}`),
      metric('Shannon limit at this efficiency', shannonEbn0Db(s.eta), 'dB', `gap ${fx(req - shannonEbn0Db(s.eta), 1)} dB`),
    );

    const sig = s.levels ? Math.sqrt(ebOf(s) / (2 * g)) : NaN;
    r.steps.push(
      `Eb/N0 = ${fx(e, 2)} dB = ${fx(g, 3)} (linear). ${s.label} carries ${s.bitsPerSym} bit${s.bitsPerSym > 1 ? 's' : ''} per symbol${s.levels ? `; on a ±1, ±3 … grid Eb = ${fx(ebOf(s), 3)}, so the noise per dimension is σ = √(Eb/2γ) = ${fx(sig, 4)}` : ''}.`,
      mod === 'fsk2nc'
        ? `Noncoherent BFSK compares the energy in the two tones: Pb = ${ch === 'awgn' ? `½·exp(−γ/2) = ½·exp(−${fx(g / 2, 3)})` : `1/(2 + γ) = 1/${fx(2 + g, 3)}`} = ${pb.toExponential(3)}.`
        : ch === 'awgn'
          ? `Exact Gray-coded BER: sum over every wrong decision of (bits that differ) × P(decision) with P = Q((d−1)/σ) − Q((d+1)/σ). Leading term ${fx((2 * (1 - 1 / s.levels)) / Math.log2(s.levels), 3)}·Q(1/σ) = ${fx((2 * (1 - 1 / s.levels)) / Math.log2(s.levels), 3)}·Q(${fx(1 / sig, 3)}); total Pb = ${pb.toExponential(3)}.`
          : `Rayleigh fading: every Q(√(cγ)) term is averaged over an exponential SNR, giving ½(1 − √(cγ/(2 + cγ))); for BPSK this is ½(1 − √(γ/(1+γ))). Total Pb = ${pb.toExponential(3)}.`,
      s.levels && ch === 'awgn' ? `Symbol error rate (exact square-QAM formula) Ps = 1 − (1 − 2(1 − 1/√M)Q(√(3kγ/(M−1))))² = ${ser.toExponential(3)}; the Gray approximation Pb ≈ Ps/k = ${(ser / s.bitsPerSym).toExponential(3)}.` : `${chName}: the fading average costs ${fx(req - requiredEbn0(mod, target, 'awgn'), 1)} dB at BER ${target.toExponential(0)} compared with a steady channel.`,
      `Monte Carlo (seed ${seed}): ${mc.bits} bits through mapper → ${ch === 'rayleigh' ? 'complex Rayleigh gain → ' : ''}AWGN → ${mod === 'fsk2nc' ? 'tone-energy comparison' : 'minimum-distance decisions'}: ${mc.errors} errors, BER ${mc.ber.toExponential(3)}, Wilson 95 % interval ${mc.lo.toExponential(2)}–${mc.hi.toExponential(2)} ${inside ? 'contains' : 'does NOT contain'} the theory.`,
      `Brent's method on log₁₀ Pb(x) − log₁₀ ${target.toExponential(0)} gives the required Eb/N0 = ${fx(req, 3)} dB.`,
      `Shannon: reliable communication at η = ${s.eta} bit/s/Hz needs Eb/N0 > (2^η − 1)/η = ${fx((2 ** s.eta - 1) / s.eta, 3)} = ${fx(shannonEbn0Db(s.eta), 2)} dB, so ${s.label} sits ${fx(req - shannonEbn0Db(s.eta), 2)} dB from the limit at this BER (−1.59 dB as η → 0).`,
    );

    // BER curves.
    const xMax = Math.max(ch === 'awgn' ? 18 : 40, e + 2);
    const xs = linspace(-4, xMax, 90);
    const curves: Series[] = IDS.map((id, i) => {
      const pts = xs.map((x) => ({ x, y: berTheory(id, 10 ** (x / 10), ch) })).filter((p) => p.y >= 1e-10);
      return { name: SCHEMES[id].label, x: pts.map((p) => p.x), y: pts.map((p) => p.y), tone: i, ...(id === mod ? {} : { style: 'dash' as const }) };
    });
    const grid = linspace(-4, xMax, 12).concat([e]).sort((a, b) => a - b);
    const mcPts = grid
      .filter((x) => berTheory(mod, 10 ** (x / 10), ch) * nBits >= 3)
      .map((x, i) => (x === e ? { x, r: mc } : { x, r: simulate(mod, x, nBits, ch, seed + 1000 + i) }))
      .filter((p) => p.r.errors > 0);
    curves.push({ name: `${s.label} Monte Carlo`, x: mcPts.map((p) => p.x), y: mcPts.map((p) => p.r.ber), style: 'points', tone: IDS.indexOf(mod) });
    r.charts.push({
      kind: 'xy',
      title: `Bit error rate, ${chName}`,
      xLabel: 'Eb/N0 (dB)',
      yLabel: 'Bit error rate',
      yLog: true,
      yMin: 1e-9,
      yMax: 0.5,
      series: curves,
      markers: [{ x: e, label: `${fx(e, 1)} dB` }],
      hlines: [{ y: target, label: 'target' }],
    });
    const ideal: { x: number; y: number }[] = [];
    if (mod === 'fsk2nc') ideal.push({ x: 0, y: 1 }, { x: 1, y: 0 });
    else for (let i = 0; i < s.levels; i++) for (let j = 0; j < (s.dims === 2 ? s.levels : 1); j++) ideal.push({ x: 2 * i - (s.levels - 1), y: s.dims === 2 ? 2 * j - (s.levels - 1) : 0 });
    r.charts.push({
      kind: 'xy',
      title: mod === 'fsk2nc' ? `Tone amplitudes at ${fx(e, 1)} dB (|tone 0| vs |tone 1|)` : `Received constellation at ${fx(e, 1)} dB${ch === 'rayleigh' ? ' (after equalising the fade)' : ''}`,
      xLabel: mod === 'fsk2nc' ? '|r₀|' : 'In-phase',
      yLabel: mod === 'fsk2nc' ? '|r₁|' : 'Quadrature',
      equalAspect: true,
      ...(ch === 'rayleigh' && mod !== 'fsk2nc' ? { yMin: -(s.levels + 2), yMax: s.levels + 2 } : {}),
      series: [
        { name: 'received', x: mc.pts.map((p) => p.x), y: mc.pts.map((p) => p.y), style: 'points', tone: 0 },
        { name: 'ideal', x: ideal.map((p) => p.x), y: ideal.map((p) => p.y), style: 'points', tone: 3 },
      ],
    });
    r.charts.push({
      kind: 'bar',
      title: `Eb/N0 needed for BER ${target.toExponential(0)} (${chName})`,
      yLabel: 'Eb/N0 (dB)',
      bars: reqAll.map((q, i) => ({ label: SCHEMES[q.id].label, value: Number(q.db.toFixed(2)), tone: i })),
    });
    const etas = linspace(0.02, 8, 80);
    r.charts.push({
      kind: 'xy',
      title: `Spectral efficiency against Eb/N0 at BER ${target.toExponential(0)}`,
      xLabel: 'Eb/N0 (dB)',
      yLabel: 'Spectral efficiency η (bit/s/Hz)',
      series: [
        { name: 'Shannon bound', x: etas.map(shannonEbn0Db), y: etas, tone: 5 },
        ...reqAll.map((q, i): Series => ({ name: SCHEMES[q.id].label, x: [q.db], y: [SCHEMES[q.id].eta], style: 'points', tone: i })),
      ],
      markers: [{ x: 10 * Math.log10(Math.LN2), label: '−1.59 dB' }],
    });
    r.tables.push({
      title: `All schemes at Eb/N0 = ${fx(e, 1)} dB (${chName})`,
      columns: ['Scheme', 'η (bit/s/Hz)', 'Theory BER', 'MC BER', 'MC 95 % interval', `Eb/N0 for ${target.toExponential(0)} (dB)`],
      rows: mcAll.map((q) => {
        const th = berTheory(q.id, g, ch);
        return [SCHEMES[q.id].label, SCHEMES[q.id].eta, th.toExponential(2), q.errors ? q.ber.toExponential(2) : '0', `${q.lo.toExponential(1)} – ${q.hi.toExponential(1)}`, fx(reqAll.find((a) => a.id === q.id)!.db, 2)];
      }),
    });
    if (pb * nBits < 10) r.warnings.push(`Only about ${fx(pb * nBits, 1)} errors are expected in ${nBits} bits: the Monte Carlo point is an upper bound, not a measurement. Raise the bit count or lower Eb/N0.`);
    if (!inside) r.warnings.push('The theory lies outside the 95 % interval for this seed; about 1 run in 20 does this by chance.');
    if (ch === 'rayleigh') r.warnings.push('Rayleigh results assume perfect channel knowledge and no diversity or coding; real systems use interleaving and FEC to recover most of the fading loss.');
    r.outputs = { ber: pb, reqEbn0: req, eta: s.eta, snrReq: req + 10 * Math.log10(s.eta) };
    r.data = { theory: pb, monteCarlo: { errors: mc.errors, bits: mc.bits, ber: mc.ber, lo: mc.lo, hi: mc.hi }, required: reqAll, all: mcAll.map((q) => ({ id: q.id, errors: q.errors, bits: q.bits, ber: q.ber, lo: q.lo, hi: q.hi })) };
    return r;
  },
  method: [
    'Bits are Gray-mapped onto a ±1, ±3 … grid per dimension (BPSK one dimension, QPSK and square QAM two). With Gray coding the I and Q rails are independent √M-level PAM signals, so the exact bit error rate is that of one rail: Pb = Σᵢ Σⱼ≠ᵢ h(i, j)·P(j | i) / (L log₂ L), where h is the number of differing bits and P(j | i) = Q((d − 1)/σ) − Q((d + 1)/σ) for a decision d away (a single tail for the outer regions). σ² = N0/2 = Eb/(2γ). For BPSK and QPSK this reduces to Q(√(2Eb/N0)); for 16-QAM it is ¾Q(√(4γ/5)) plus small terms. The exact square-QAM symbol error rate Ps = 1 − (1 − 2(1 − 1/√M)Q(√(3kγ/(M − 1))))² and the usual approximation Pb ≈ Ps/k are shown for comparison. Noncoherent BFSK: Pb = ½ exp(−Eb/2N0).',
    'Rayleigh flat fading multiplies the signal by a complex Gaussian gain with mean power 1. Averaging Q(√(cγ)) over the exponential distribution of the instantaneous SNR gives ½(1 − √(cγ/(2 + cγ))), so every term above has a closed form; for BPSK it is ½(1 − √(γ/(1 + γ))) and for noncoherent BFSK 1/(2 + γ).',
    'The Monte Carlo runs the real chain: random symbols, Gray mapping, complex fading gain, Gaussian noise (seeded mulberry32 + Box–Muller), coherent equalisation and minimum-distance decisions (or tone-energy comparison for FSK). Bit errors are counted and given a Wilson 95 % score interval, which stays honest when there are few errors.',
    'The Eb/N0 needed for a target BER is the root of log₁₀ Pb(x) − log₁₀ target found by Brent\'s method. Spectral efficiencies assume Nyquist bandwidth (η = bits per symbol, ½ for orthogonal BFSK). Shannon\'s capacity gives Eb/N0 > (2^η − 1)/η, which tends to ln 2 = −1.59 dB as η → 0.',
  ],
  limits: [
    'Uncoded, ideal synchronisation and perfect channel knowledge; no phase noise, no intersymbol interference.',
    'Fading is flat and independent symbol to symbol (fully interleaved); no diversity.',
    'Validated against BPSK 1.0×10⁻⁵ at 9.6 dB, 16-QAM 1.75×10⁻³ at 10 dB, BPSK 10⁻⁶ at 10.5 dB and the −1.59 dB Shannon limit.',
  ],
  references: [
    'J. G. Proakis, M. Salehi, Digital Communications, 5th ed., McGraw-Hill 2008, ch. 4 and 13.',
    'B. Sklar, Digital Communications: Fundamentals and Applications, 2nd ed., Prentice Hall 2001, ch. 4 and 9.',
    'K. Cho, D. Yoon, "On the general BER expression of one- and two-dimensional amplitude modulations", IEEE Trans. Commun. 50(7), 1074–1080, 2002.',
    'E. B. Wilson, "Probable inference, the law of succession, and statistical inference", J. Am. Stat. Assoc. 22, 209–212, 1927.',
  ],
  chains: [
    { to: 'link', label: 'Use the required SNR in a link budget', map: (o) => ({ snrReq: Number(Math.min(50, o.snrReq!).toFixed(2)) }) },
    { to: 'cascade', label: 'Check a receiver chain against this SNR', map: (o) => ({ snrMin: Number(Math.min(40, o.snrReq!).toFixed(2)) }) },
  ],
};
