// Yagi–Uda design by differential evolution, scoring every candidate with the
// thin-wire moment-method solver. Shared by the browser tool and the API (which
// calls `optimiseYagi` with a larger time budget).
//
// Geometry: free space, boom along +x (reflector at x = 0, directors toward +x),
// elements parallel to y and centred on the boom, element 2 is the driven one
// with the source at its centre. Each element has an even number of segments so
// that a node (and therefore the feed gap) sits exactly at its middle.

import { gamma, vswr, c } from '../core/complex.js';
import { differentialEvolution } from '../core/optimise.js';
import { C0, gainDbi, solve, type WireModel } from './wire.js';

export interface YagiSpec {
  freqMHz: number;
  elements: number; // 3..8
  boomMax: number; // m
  radiusMm: number;
  z0: number;
  wGain: number;
  wFb: number;
  wSwr: number;
  seed: number;
  budgetMs: number;
  generations: number;
}

export interface YagiScore {
  score: number;
  gainDbi: number;
  fb: number;
  swr: number; // worst SWR over f·(0.985, 1, 1.015)
  swrCentre: number;
  zin: { re: number; im: number };
}

export interface YagiResult {
  lengths: number[]; // full element lengths, m
  positions: number[]; // x positions, m (reflector at 0)
  gainDbi: number;
  fb: number;
  swr: number;
  zin: { re: number; im: number };
  score: number;
  seedScore: number;
  seedLengths: number[];
  seedPositions: number[];
  history: number[];
  evaluations: number;
  generations: number;
  ms: number;
  stoppedBy: 'budget' | 'generations';
}

/** Segments per element: even, so the centre is a node. */
export const YAGI_SEGMENTS = 12;
export const LEN_MIN = 0.38;
export const LEN_MAX = 0.56;
export const SP_MIN = 0.08;
export const SP_MAX = 0.4;
export const FB_CAP = 30;
const BAND = [0.985, 1, 1.015];

export const wavelength = (freqMHz: number): number => C0 / (freqMHz * 1e6);

export function yagiModel(lengths: number[], positions: number[], radiusMm: number, segments = YAGI_SEGMENTS): WireModel {
  return {
    wires: lengths.map((L, i) => ({
      a: [positions[i]!, -L / 2, 0],
      b: [positions[i]!, L / 2, 0],
      radius: radiusMm / 1000,
      segments,
    })),
    ground: false,
    feed: { wire: 1, at: 0.5 },
  };
}

/** Check the spec can be built at all; throws a plain message if not. */
export function checkSpec(spec: YagiSpec): void {
  const lam = wavelength(spec.freqMHz);
  if (!(spec.elements >= 3 && spec.elements <= 8 && Number.isInteger(spec.elements))) throw new Error('A Yagi here has 3 to 8 elements.');
  const minBoom = (spec.elements - 1) * SP_MIN * lam;
  if (spec.boomMax < minBoom - 1e-12)
    throw new Error(`Boom too short: ${spec.elements} elements need at least ${minBoom.toFixed(3)} m (${spec.elements - 1} × 0.08 λ) at ${spec.freqMHz} MHz.`);
  const segLen = (LEN_MIN * lam) / YAGI_SEGMENTS;
  if (spec.radiusMm / 1000 > segLen / 4)
    throw new Error(`Element radius ${spec.radiusMm} mm is too fat for ${spec.freqMHz} MHz: the thin-wire model needs radius below ${((segLen / 4) * 1000).toFixed(2)} mm.`);
}

/** Classic textbook starting design, squeezed (never below 0.08 λ) to fit the boom. */
export function textbookYagi(spec: YagiSpec): { lengths: number[]; positions: number[] } {
  const lam = wavelength(spec.freqMHz);
  const n = spec.elements;
  const lenL: number[] = [0.5, 0.47];
  for (let d = 0; d < n - 2; d++) lenL.push(Math.max(0.43, 0.44 - 0.003 * d));
  const spL: number[] = [0.2, 0.15];
  for (let d = 2; d < n - 1; d++) spL.push(Math.min(0.25, 0.18 + 0.025 * (d - 1)));
  const sp = squeeze(spL.slice(0, n - 1), spec.boomMax / lam);
  const positions = [0];
  for (const s of sp) positions.push(positions[positions.length - 1]! + s * lam);
  return { lengths: lenL.map((l) => l * lam), positions };
}

/** Score a design (lower is better). Lengths and positions in metres. */
export function scoreDesign(spec: YagiSpec, lengths: number[], positions: number[]): YagiScore {
  const lam = wavelength(spec.freqMHz);
  const f0 = spec.freqMHz * 1e6;
  const boom = positions[positions.length - 1]! - positions[0]!;
  const bad = { gainDbi: -300, fb: 0, swr: Infinity, swrCentre: Infinity, zin: { re: NaN, im: NaN } };
  if (boom > spec.boomMax * (1 + 1e-9) + 1e-12) return { score: 1000 + (100 * (boom - spec.boomMax)) / lam, ...bad };
  const model = yagiModel(lengths, positions, spec.radiusMm);
  let worst = 1;
  let centre: ReturnType<typeof solve> | null = null;
  try {
    for (const m of BAND) {
      const s = solve(model, f0 * m);
      const sw = vswr(gamma(c(s.zin.re, s.zin.im), spec.z0));
      worst = Math.max(worst, Number.isFinite(sw) ? sw : 1e6);
      if (m === 1) centre = s;
    }
  } catch {
    return { score: Infinity, ...bad };
  }
  const s = centre!;
  const g = gainDbi(s, 90, 0); // toward +x, the director end
  let rear = -300;
  for (let p = 120; p <= 240; p += 10) rear = Math.max(rear, gainDbi(s, 90, p));
  const fb = g - rear;
  const swrC = vswr(gamma(c(s.zin.re, s.zin.im), spec.z0));
  const pen = Math.min(worst, 20) - 1;
  const score = -spec.wGain * g - spec.wFb * Math.min(fb, FB_CAP) + spec.wSwr * pen;
  return { score: Number.isFinite(score) ? score : Infinity, gainDbi: g, fb, swr: worst, swrCentre: swrC, zin: s.zin };
}

/**
 * Squeeze spacings (in λ) so they add up to at most B, never pushing any below
 * SP_MIN: s ← SP_MIN + (s − SP_MIN)·t. This maps the whole search box onto
 * buildable designs, so the boom limit is met by construction.
 */
export function squeeze(sp: number[], B: number): number[] {
  const sum = sp.reduce((a, b) => a + b, 0);
  if (sum <= B) return sp.slice();
  const base = SP_MIN * sp.length;
  const t = Math.max(0, (B - base) / (sum - base));
  return sp.map((s) => SP_MIN + (s - SP_MIN) * t);
}

/** Decode the DE vector [half-lengths (λ)…, spacings (λ)…] into metres, fitting the boom. */
export function decode(x: number[], n: number, lam: number, boomMax = Infinity): { lengths: number[]; positions: number[] } {
  const lengths = x.slice(0, n).map((h) => 2 * h * lam);
  const sp = squeeze(x.slice(n, 2 * n - 1), boomMax / lam);
  const positions = [0];
  for (let i = 0; i < n - 1; i++) positions.push(positions[i]! + sp[i]! * lam);
  return { lengths, positions };
}

export function encode(lengths: number[], positions: number[], lam: number): number[] {
  const x = lengths.map((L) => L / (2 * lam));
  for (let i = 1; i < positions.length; i++) x.push((positions[i]! - positions[i - 1]!) / lam);
  return x;
}

export function optimiseYagi(spec: YagiSpec): YagiResult {
  checkSpec(spec);
  const t0 = Date.now();
  const lam = wavelength(spec.freqMHz);
  const n = spec.elements;
  const lower = [...Array<number>(n).fill(LEN_MIN / 2), ...Array<number>(n - 1).fill(SP_MIN)];
  const upper = [...Array<number>(n).fill(LEN_MAX / 2), ...Array<number>(n - 1).fill(SP_MAX)];
  const seed = textbookYagi(spec);
  const start = encode(seed.lengths, seed.positions, lam).map((v, i) => Math.min(upper[i]!, Math.max(lower[i]!, v)));
  const seedDesign = decode(start, n, lam, spec.boomMax);
  const seedScore = scoreDesign(spec, seedDesign.lengths, seedDesign.positions).score;
  const dim = lower.length;
  // Leave room for the final analysis after the search. DE checks the clock
  // once per generation; the objective itself refuses work a little after the
  // deadline so one slow generation cannot overrun the budget.
  const deadline = t0 + Math.max(200, spec.budgetMs - 150);
  let timedOut = false;
  const f = (x: number[]) => {
    if (Date.now() > deadline + 250) {
      timedOut = true;
      return Infinity;
    }
    const d = decode(x, n, lam, spec.boomMax);
    return scoreDesign(spec, d.lengths, d.positions).score;
  };
  const de = differentialEvolution(f, {
    lower,
    upper,
    population: Math.min(16, Math.max(10, 2 * dim)),
    generations: spec.generations,
    F: 0.6,
    CR: 0.85,
    seed: spec.seed,
    budgetMs: Math.max(0, deadline - Date.now()),
    start,
  });
  const best = de.f <= seedScore ? decode(de.x, n, lam, spec.boomMax) : seedDesign;
  const sc = scoreDesign(spec, best.lengths, best.positions);
  return {
    lengths: best.lengths,
    positions: best.positions,
    gainDbi: sc.gainDbi,
    fb: sc.fb,
    swr: sc.swr,
    zin: sc.zin,
    score: sc.score,
    seedScore,
    seedLengths: seedDesign.lengths,
    seedPositions: seedDesign.positions,
    history: de.history,
    evaluations: de.evaluations,
    generations: de.generations,
    ms: Date.now() - t0,
    stoppedBy: timedOut || de.generations < spec.generations ? 'budget' : 'generations',
  };
}

/** Goal presets for the objective weights. */
export const YAGI_GOALS: Record<string, { label: string; wGain: number; wFb: number; wSwr: number }> = {
  gain: { label: 'Maximum gain', wGain: 1, wFb: 0.05, wSwr: 0.5 },
  balanced: { label: 'Balanced (gain, F/B, match)', wGain: 1, wFb: 0.25, wSwr: 1.5 },
  fb: { label: 'Clean front-to-back', wGain: 0.5, wFb: 0.6, wSwr: 1.5 },
};
