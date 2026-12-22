// Thin-wire method of moments (Harrington's formulation of the mixed-potential
// electric-field integral equation), with general junctions and a perfectly
// conducting ground by image theory.
//
// Each basis function is a current "pulse" that runs from the middle of one
// segment, through a shared node, to the middle of the next segment. Its charge
// (from continuity) sits uniformly on the two segments, minus on the first and
// plus on the second. Testing each basis along its own path gives
//
//   Z_mn = jωμ Σ d_a·d_b ψ(a, b) + 1/(jωε) Σ σ_a σ_b ψ(seg_a, seg_b)
//
// where ψ is the reduced-kernel Green's function averaged over a source
// segment: (1/L)∫ e^{-jkR} / (4πR) dl, R = √(|r − r'|² + a²). Its 1/R part is
// integrated exactly (asinh), the smooth rest by 8-point Gauss–Legendre.

import { cmatrix, cvector, luDecompose, luSolve, type CVector } from '../core/linalg.js';
import { gaussLegendre } from '../core/special.js';

export type Vec3 = [number, number, number];

export interface Wire {
  a: Vec3;
  b: Vec3;
  radius: number; // metres
  segments: number;
}

export interface WireModel {
  wires: Wire[];
  ground: boolean; // perfect ground plane at z = 0
  feed: { wire: number; at: number }; // at: 0..1 position along the wire
  /** Optional lumped loads (ohms) at positions along wires. */
  loads?: { wire: number; at: number; r: number; x: number }[];
}

export const C0 = 299_792_458;
export const MU0 = 4e-7 * Math.PI;
export const EPS0 = 1 / (MU0 * C0 * C0);
export const ETA0 = MU0 * C0;

interface Segment {
  p0: Vec3;
  p1: Vec3;
  mid: Vec3;
  len: number;
  radius: number;
  wire: number;
}

interface Half {
  p0: Vec3; // start of the half segment
  p1: Vec3;
  mid: Vec3;
  d: Vec3; // directed vector along the basis current
  len: number;
  radius: number;
}

interface Basis {
  halves: number[]; // indices into halves[]
  charges: { seg: number; sign: number }[];
  node: Vec3;
  ground: boolean;
  wire: number;
  t: number; // position along its wire (0..1), for plots
  nodeKey: string;
  inWire: number; // wire the current arrives from (−1: from the ground)
  outWire: number; // wire the current leaves along
}

export interface Solution {
  freqHz: number;
  wavelength: number;
  zin: { re: number; im: number };
  feedCurrent: { re: number; im: number };
  currents: CVector; // per basis
  bases: { node: Vec3; wire: number; t: number }[];
  segments: { p0: Vec3; p1: Vec3; wire: number }[];
  /** Current magnitude at each segment midpoint (average of its bases). */
  segmentCurrent: number[];
  unknowns: number;
  ground: boolean;
  /** internal: geometry needed for the far field */
  _halves: Half[];
  _halfBasis: number[];
  _k: number;
}

const sub3 = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add3 = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul3 = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot3 = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len3 = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
const mirror = (a: Vec3): Vec3 => [a[0], a[1], -a[2]];

const GL8 = gaussLegendre(8);

/** ψ(r, segment) = (1/L) ∫ e^{-jkR}/(4πR) dl with the reduced kernel. Returns [re, im]. */
export function psi(r: Vec3, p0: Vec3, p1: Vec3, radius: number, k: number): [number, number] {
  const axis = sub3(p1, p0);
  const L = len3(axis);
  const u = mul3(axis, 1 / L);
  const w = sub3(r, p0);
  const t = dot3(w, u);
  const perp2 = Math.max(0, dot3(w, w) - t * t);
  const rho2 = perp2 + radius * radius;
  const rho = Math.sqrt(rho2);
  // Exact part: ∫_0^L dl / √(ρ² + (t − l)²)
  const exact = Math.asinh((L - t) / rho) + Math.asinh(t / rho);
  // Smooth part: ∫ (e^{-jkR} − 1)/R dl by Gauss–Legendre.
  let sr = 0;
  let si = 0;
  for (let i = 0; i < 8; i++) {
    const l = 0.5 * L * (GL8.x[i]! + 1);
    const R = Math.sqrt(rho2 + (t - l) * (t - l));
    const kr = k * R;
    // (cos kR − 1)/R, stable for small kR
    const cm1 = kr < 1e-3 ? -0.5 * kr * kr : Math.cos(kr) - 1;
    sr += GL8.w[i]! * (cm1 / R);
    si += GL8.w[i]! * (-Math.sin(kr) / R);
  }
  sr *= 0.5 * L;
  si *= 0.5 * L;
  const f = 1 / (4 * Math.PI * L);
  return [(exact + sr) * f, si * f];
}

const key = (p: Vec3, tol: number) => `${Math.round(p[0] / tol)},${Math.round(p[1] / tol)},${Math.round(p[2] / tol)}`;

export function buildGeometry(model: WireModel) {
  const segs: Segment[] = [];
  const wireSegStart: number[] = [];
  let maxDim = 0;
  for (const w of model.wires) maxDim = Math.max(maxDim, len3(w.a), len3(w.b));
  const tol = Math.max(1e-9, maxDim * 1e-6);
  model.wires.forEach((w, wi) => {
    wireSegStart.push(segs.length);
    const n = w.segments;
    for (let i = 0; i < n; i++) {
      const p0 = add3(w.a, mul3(sub3(w.b, w.a), i / n));
      const p1 = add3(w.a, mul3(sub3(w.b, w.a), (i + 1) / n));
      segs.push({ p0, p1, mid: mul3(add3(p0, p1), 0.5), len: len3(sub3(p1, p0)), radius: w.radius, wire: wi });
    }
  });
  // Group segment ends by node.
  const nodes = new Map<string, { p: Vec3; ends: { seg: number; atStart: boolean }[] }>();
  segs.forEach((s, i) => {
    for (const atStart of [true, false]) {
      const p = atStart ? s.p0 : s.p1;
      const kk = key(p, tol);
      let nd = nodes.get(kk);
      if (!nd) {
        nd = { p, ends: [] };
        nodes.set(kk, nd);
      }
      nd.ends.push({ seg: i, atStart });
    }
  });
  const halves: Half[] = [];
  const bases: Basis[] = [];
  const halfAt = (seg: number, atStart: boolean, intoNode: boolean): number => {
    const s = segs[seg]!;
    const node = atStart ? s.p0 : s.p1;
    const from = intoNode ? s.mid : node;
    const to = intoNode ? node : s.mid;
    halves.push({ p0: from, p1: to, mid: mul3(add3(from, to), 0.5), d: sub3(to, from), len: s.len / 2, radius: s.radius });
    return halves.length - 1;
  };
  const tAlong = (seg: number, atStart: boolean) => {
    const s = segs[seg]!;
    const w = model.wires[s.wire]!;
    const idx = seg - wireSegStart[s.wire]!;
    return (idx + (atStart ? 0 : 1)) / w.segments;
  };
  for (const [kk, nd] of nodes) {
    const onGround = model.ground && Math.abs(nd.p[2]) <= tol;
    const ends = nd.ends;
    if (ends.length >= 2) {
      const first = ends[0]!;
      for (let j = 1; j < ends.length; j++) {
        const e = ends[j]!;
        const h1 = halfAt(first.seg, first.atStart, true);
        const h2 = halfAt(e.seg, e.atStart, false);
        bases.push({
          halves: [h1, h2],
          charges: [
            { seg: first.seg, sign: -1 },
            { seg: e.seg, sign: 1 },
          ],
          node: nd.p,
          ground: false,
          wire: segs[e.seg]!.wire,
          t: tAlong(e.seg, e.atStart),
          nodeKey: kk,
          inWire: segs[first.seg]!.wire,
          outWire: segs[e.seg]!.wire,
        });
      }
    }
    if (onGround) {
      // Each segment touching the ground carries its own current into it.
      for (const e of ends) {
        const h = halfAt(e.seg, e.atStart, false);
        const w = segs[e.seg]!.wire;
        bases.push({ halves: [h], charges: [{ seg: e.seg, sign: 1 }], node: nd.p, ground: true, wire: w, t: tAlong(e.seg, e.atStart), nodeKey: kk, inWire: -1, outWire: w });
      }
    }
  }
  return { segs, halves, bases, wireSegStart };
}

export function validateModel(model: WireModel, freqHz: number): string[] {
  const problems: string[] = [];
  const lambda = C0 / freqHz;
  let total = 0;
  model.wires.forEach((w, i) => {
    const L = len3(sub3(w.b, w.a));
    total += w.segments;
    if (!(L > 0)) problems.push(`wire ${i + 1} has zero length`);
    const segLen = L / w.segments;
    if (segLen < 4 * w.radius) problems.push(`wire ${i + 1}: segments are shorter than 4× the radius (thin-wire assumption breaks)`);
    if (segLen > lambda / 8) problems.push(`wire ${i + 1}: segments longer than λ/8; add segments for accuracy`);
    if (model.ground && (w.a[2] < -1e-9 || w.b[2] < -1e-9)) problems.push(`wire ${i + 1} goes below the ground plane`);
  });
  if (total > 300) problems.push('more than 300 segments in total');
  if (model.feed.wire < 0 || model.feed.wire >= model.wires.length) problems.push('feed wire does not exist');
  return problems;
}

function gapCrossings(model: WireModel, bases: Basis[], wire: number, at: number): { i: number; s: number }[] {
  const w = model.wires[wire];
  if (!w) throw new Error('feed or load wire does not exist');
  const target = add3(w.a, mul3(sub3(w.b, w.a), at));
  let bestKey = '';
  let bd = Infinity;
  for (const b of bases) {
    if (b.inWire !== wire && b.outWire !== wire) continue;
    const d = len3(sub3(b.node, target));
    if (d < bd - 1e-12) {
      bd = d;
      bestKey = b.nodeKey;
    }
  }
  if (!bestKey) throw new Error(`wire ${wire + 1} has no place to put a source or load`);
  const out: { i: number; s: number }[] = [];
  bases.forEach((b, i) => {
    if (b.nodeKey !== bestKey) return;
    if (b.outWire === wire) out.push({ i, s: 1 });
    else if (b.inWire === wire) out.push({ i, s: -1 });
  });
  return out;
}

/** Solve the wire model at one frequency. */
export function solve(model: WireModel, freqHz: number): Solution {
  const lambda = C0 / freqHz;
  const k = (2 * Math.PI) / lambda;
  const omega = 2 * Math.PI * freqHz;
  const { segs, halves, bases } = buildGeometry(model);
  const n = bases.length;
  if (n === 0) throw new Error('no current paths: wires need at least two segments or a ground connection');
  const S = segs.length;
  const H = halves.length;
  // ψ for scalar potential: observation at segment midpoints, sources segments (with image).
  const psR = new Float64Array(S * S);
  const psI = new Float64Array(S * S);
  for (let i = 0; i < S; i++) {
    for (let j = 0; j < S; j++) {
      const s = segs[j]!;
      let [re, im] = psi(segs[i]!.mid, s.p0, s.p1, s.radius, k);
      if (model.ground) {
        const [gr, gi] = psi(segs[i]!.mid, mirror(s.p0), mirror(s.p1), s.radius, k);
        re -= gr;
        im -= gi;
      }
      psR[i * S + j] = re;
      psI[i * S + j] = im;
    }
  }
  // Vector potential: observation at half-segment midpoints, sources half-segments.
  // We need d_a·d_b ψ(a,b) − d_a·M(d_b) ψ(a, M b).
  const vR = new Float64Array(H * H);
  const vI = new Float64Array(H * H);
  for (let a = 0; a < H; a++) {
    const ha = halves[a]!;
    for (let b = 0; b < H; b++) {
      const hb = halves[b]!;
      const [re, im] = psi(ha.mid, hb.p0, hb.p1, hb.radius, k);
      const dd = dot3(ha.d, hb.d);
      let r = dd * re;
      let ii = dd * im;
      if (model.ground) {
        const [gr, gi] = psi(ha.mid, mirror(hb.p0), mirror(hb.p1), hb.radius, k);
        const dm = dot3(ha.d, mirror(hb.d));
        r -= dm * gr;
        ii -= dm * gi;
      }
      vR[a * H + b] = r;
      vI[a * H + b] = ii;
    }
  }
  const Z = cmatrix(n);
  const wm = omega * MU0;
  const we = 1 / (omega * EPS0);
  for (let m = 0; m < n; m++) {
    const bm = bases[m]!;
    for (let q = 0; q < n; q++) {
      const bq = bases[q]!;
      let ar = 0;
      let ai = 0;
      for (const ha of bm.halves) for (const hb of bq.halves) {
        ar += vR[ha * H + hb]!;
        ai += vI[ha * H + hb]!;
      }
      let sr = 0;
      let si = 0;
      for (const ca of bm.charges) for (const cb of bq.charges) {
        const s = ca.sign * cb.sign;
        sr += s * psR[ca.seg * S + cb.seg]!;
        si += s * psI[ca.seg * S + cb.seg]!;
      }
      // jωμ (ar + j ai) + (1/(jωε)) (sr + j si) = jωμ ar − ωμ ai − j we sr + we si
      Z.re[m * n + q] = -wm * ai + we * si;
      Z.im[m * n + q] = wm * ar - we * sr;
    }
  }
  // Feeds and loads are gaps across a wire at a node: every basis whose path
  // crosses that gap sees its voltage, with a sign for the direction it crosses.
  const feedI = gapCrossings(model, bases, model.feed.wire, model.feed.at);
  for (const ld of model.loads ?? []) {
    const cr = gapCrossings(model, bases, ld.wire, ld.at);
    for (const a of cr) for (const b of cr) {
      Z.re[a.i * n + b.i] = Z.re[a.i * n + b.i]! + a.s * b.s * ld.r;
      Z.im[a.i * n + b.i] = Z.im[a.i * n + b.i]! + a.s * b.s * ld.x;
    }
  }
  const V = cvector(n);
  for (const g of feedI) V.re[g.i] = g.s;
  const lu = luDecompose(Z);
  const I = luSolve(lu, V);
  let ir = 0;
  let ii = 0;
  for (const g of feedI) {
    ir += g.s * I.re[g.i]!;
    ii += g.s * I.im[g.i]!;
  }
  const den = ir * ir + ii * ii;
  const zin = { re: ir / den, im: -ii / den };
  // Segment current magnitude (average of bases touching each segment).
  const acc = new Float64Array(S);
  const cnt = new Float64Array(S);
  bases.forEach((b, i) => {
    const mag = Math.hypot(I.re[i]!, I.im[i]!);
    for (const ch of b.charges) {
      acc[ch.seg] = acc[ch.seg]! + mag;
      cnt[ch.seg] = cnt[ch.seg]! + 1;
    }
  });
  const halfBasis = new Array<number>(H).fill(-1);
  bases.forEach((b, i) => b.halves.forEach((h) => (halfBasis[h] = i)));
  return {
    freqHz,
    wavelength: lambda,
    zin,
    feedCurrent: { re: ir, im: ii },
    currents: I,
    bases: bases.map((b) => ({ node: b.node, wire: b.wire, t: b.t })),
    segments: segs.map((s) => ({ p0: s.p0, p1: s.p1, wire: s.wire })),
    segmentCurrent: Array.from(acc, (v, i) => (cnt[i]! > 0 ? v / cnt[i]! : 0)),
    unknowns: n,
    ground: model.ground,
    _halves: halves,
    _halfBasis: halfBasis,
    _k: k,
  };
}

/** Input power (W) for the 1 V source used by `solve`. */
export const inputPower = (s: Solution): number => 0.5 * s.feedCurrent.re;

/**
 * Far-field radiation intensity U(θ, φ) in W/sr for the 1 V source.
 * Each half segment is a uniform current element; its phase is averaged over
 * its length (sinc factor). With ground on, the image currents are added and
 * the field below the horizon is zero.
 */
export function intensity(s: Solution, thetaDeg: number, phiDeg: number): { u: number; eTheta: number; ePhi: number } {
  const th = (thetaDeg * Math.PI) / 180;
  const ph = (phiDeg * Math.PI) / 180;
  if (s.ground && th > Math.PI / 2 + 1e-12) return { u: 0, eTheta: 0, ePhi: 0 };
  const st = Math.sin(th);
  const ct = Math.cos(th);
  const sp = Math.sin(ph);
  const cp = Math.cos(ph);
  const rhat: Vec3 = [st * cp, st * sp, ct];
  const that: Vec3 = [ct * cp, ct * sp, -st];
  const phat: Vec3 = [-sp, cp, 0];
  const k = s._k;
  let axr = 0, axi = 0, ayr = 0, ayi = 0, azr = 0, azi = 0;
  const addElem = (mid: Vec3, d: Vec3, cr: number, ci: number) => {
    const x = (k * dot3(rhat, d)) / 2;
    const sinc = Math.abs(x) < 1e-8 ? 1 : Math.sin(x) / x;
    const phase = k * dot3(rhat, mid);
    const er = Math.cos(phase) * sinc;
    const ei = Math.sin(phase) * sinc;
    const pr = cr * er - ci * ei;
    const pi = cr * ei + ci * er;
    axr += pr * d[0]; axi += pi * d[0];
    ayr += pr * d[1]; ayi += pi * d[1];
    azr += pr * d[2]; azi += pi * d[2];
  };
  s._halves.forEach((h, hi) => {
    const b = s._halfBasis[hi]!;
    if (b < 0) return;
    const cr = s.currents.re[b]!;
    const ci = s.currents.im[b]!;
    addElem(h.mid, h.d, cr, ci);
    if (s.ground) {
      const md = mirror(h.d);
      addElem(mirror(h.mid), [-md[0], -md[1], -md[2]], cr, ci);
    }
  });
  const atr = axr * that[0] + ayr * that[1] + azr * that[2];
  const ati = axi * that[0] + ayi * that[1] + azi * that[2];
  const apr = axr * phat[0] + ayr * phat[1];
  const api = axi * phat[0] + ayi * phat[1];
  const omega = 2 * Math.PI * s.freqHz;
  const f = (omega * MU0) / (4 * Math.PI);
  const eTheta2 = f * f * (atr * atr + ati * ati);
  const ePhi2 = f * f * (apr * apr + api * api);
  return { u: (eTheta2 + ePhi2) / (2 * ETA0), eTheta: Math.sqrt(eTheta2), ePhi: Math.sqrt(ePhi2) };
}

/** Gain in dBi (lossless conductors, so gain = directivity × mismatch-free). */
export function gainDbi(s: Solution, thetaDeg: number, phiDeg: number): number {
  const p = inputPower(s);
  const u = intensity(s, thetaDeg, phiDeg).u;
  const g = (4 * Math.PI * u) / p;
  return g > 1e-30 ? 10 * Math.log10(g) : -300;
}

/** Total radiated power by integrating U over the sphere (for energy checks). */
export function radiatedPower(s: Solution, nTheta = 90, nPhi = 72): number {
  let p = 0;
  const dth = Math.PI / nTheta;
  const dph = (2 * Math.PI) / nPhi;
  for (let i = 0; i < nTheta; i++) {
    const th = (i + 0.5) * dth;
    for (let j = 0; j < nPhi; j++) {
      const ph = (j + 0.5) * dph;
      p += intensity(s, (th * 180) / Math.PI, (ph * 180) / Math.PI).u * Math.sin(th) * dth * dph;
    }
  }
  return p;
}

/** Sample the gain on a θ×φ grid for plots and the 3D view. */
export function patternGrid(s: Solution, nTheta = 37, nPhi = 73) {
  const thetaDeg: number[] = [];
  const phiDeg: number[] = [];
  for (let i = 0; i < nTheta; i++) thetaDeg.push((180 * i) / (nTheta - 1));
  for (let j = 0; j < nPhi; j++) phiDeg.push((360 * j) / (nPhi - 1));
  const gain = thetaDeg.map((t) => phiDeg.map((p) => gainDbi(s, t, p)));
  let peak = -Infinity;
  let at = { theta: 0, phi: 0 };
  gain.forEach((row, i) =>
    row.forEach((g, j) => {
      if (g > peak) {
        peak = g;
        at = { theta: thetaDeg[i]!, phi: phiDeg[j]! };
      }
    }),
  );
  return { thetaDeg, phiDeg, gain, peak, at };
}
