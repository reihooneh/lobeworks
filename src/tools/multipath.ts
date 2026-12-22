// Tool: two-ray ground reflection with the complex Fresnel coefficient of
// real ground, nulls, breakpoint and height gain.
import { num, str } from '../core/validate.js';
import { abs, add, arg, c, div, expj, mul, neg, scale, sqrt, sub, type Complex } from '../core/complex.js';
import { fx, linspace, logspace, metric } from './common.js';
import { emptyResult, type ToolDef } from './types.js';

const C0 = 299792458;

export type Pol = 'vertical' | 'horizontal';

/** Typical ground constants at VHF/UHF (ITU-R P.527 curves; city from P.832). */
export const GROUNDS: Record<string, { label: string; er: number; sigma: number }> = {
  sea: { label: 'Sea water', er: 70, sigma: 5 },
  wet: { label: 'Wet ground', er: 30, sigma: 1e-2 },
  average: { label: 'Average (medium dry) ground', er: 15, sigma: 1e-3 },
  dry: { label: 'Very dry ground', er: 3, sigma: 1e-4 },
  city: { label: 'City / industrial', er: 5, sigma: 1e-3 },
};

/** Complex relative permittivity ε_c = ε_r − j60σλ. */
export const complexPermittivity = (er: number, sigma: number, lam: number): Complex => c(er, -60 * sigma * lam);

/** Fresnel reflection coefficient of a flat ground at grazing angle ψ (rad). */
export function reflection(psi: number, epsC: Complex, pol: Pol): Complex {
  const s = Math.sin(psi);
  const cos2 = Math.cos(psi) ** 2;
  const root = sqrt(sub(epsC, c(cos2)));
  if (pol === 'horizontal') return div(sub(c(s), root), add(c(s), root));
  const es = scale(epsC, s);
  return div(sub(es, root), add(es, root));
}

export type GammaFn = (psi: number) => Complex;

export interface TwoRay {
  r1: number;
  r2: number;
  delta: number; // path difference r2 − r1, m
  psi: number; // grazing angle, rad
  gamma: Complex;
  s: Complex; // field relative to free space over r1
  fsl: number; // free-space loss over r1, dB
  loss: number; // two-ray path loss, dB
  excess: number; // loss − fsl, dB
}

/** Two-ray field at ground distance d (m) between heights h1, h2 (m). */
export function twoRay(d: number, h1: number, h2: number, lam: number, gammaFn: GammaFn): TwoRay {
  const r1 = Math.hypot(d, h1 - h2);
  const r2 = Math.hypot(d, h1 + h2);
  const delta = (4 * h1 * h2) / (r1 + r2); // no cancellation at long range
  const psi = Math.atan2(h1 + h2, d);
  const gamma = gammaFn(psi);
  const k = (2 * Math.PI) / lam;
  const s = add(c(1), scale(mul(gamma, expj(-k * delta)), r1 / r2));
  const fsl = 20 * Math.log10((4 * Math.PI * r1) / lam);
  const excess = -20 * Math.log10(Math.max(abs(s), 1e-6));
  return { r1, r2, delta, psi, gamma, s, fsl, loss: fsl + excess, excess };
}

/** Plane-earth loss 40 log d − 20 log(h1 h2), d and h in metres. */
export const planeEarthDb = (d: number, h1: number, h2: number): number => 40 * Math.log10(d) - 20 * Math.log10(h1 * h2);

/** Phase that sets the interference: Φ = kΔ − arg(−Γ). Nulls at Φ = 2πm. */
export function nullPhase(d: number, h1: number, h2: number, lam: number, gammaFn: GammaFn): number {
  const t = twoRay(d, h1, h2, lam, gammaFn);
  return (2 * Math.PI * t.delta) / lam - arg(neg(t.gamma));
}

function solvePhase(target: number, a: number, b: number, f: (d: number) => number): number | null {
  let fa = f(a) - target;
  const fb = f(b) - target;
  if (fa * fb > 0) return null;
  let lo = a;
  let hi = b;
  for (let i = 0; i < 100; i++) {
    const mid = Math.sqrt(lo * hi);
    const fm = f(mid) - target;
    if (fm * fa <= 0) hi = mid;
    else {
      lo = mid;
      fa = fm;
    }
    if (hi / lo - 1 < 1e-13) break;
  }
  return Math.sqrt(lo * hi);
}

function goldenMin(f: (x: number) => number, a: number, b: number): number {
  const g = (Math.sqrt(5) - 1) / 2;
  let x1 = b - g * (b - a);
  let x2 = a + g * (b - a);
  let f1 = f(x1);
  let f2 = f(x2);
  for (let i = 0; i < 120 && b - a > 1e-12 * b; i++) {
    if (f1 < f2) {
      b = x2;
      x2 = x1;
      f2 = f1;
      x1 = b - g * (b - a);
      f1 = f(x1);
    } else {
      a = x1;
      x1 = x2;
      f1 = f2;
      x2 = a + g * (b - a);
      f2 = f(x2);
    }
  }
  return 0.5 * (a + b);
}

export interface Null {
  m: number;
  predicted: number; // m, from Φ = 2πm
  found: number; // m, numerical minimum of |S|
  depthDb: number; // excess loss at the minimum
}

/** The `count` nulls farthest out in [dmin, dmax] (m), predicted and found numerically. */
export function findNulls(dmin: number, dmax: number, h1: number, h2: number, lam: number, gammaFn: GammaFn, count = 20): { nulls: Null[]; total: number } {
  const phi = (d: number) => nullPhase(d, h1, h2, lam, gammaFn);
  const pNear = phi(dmin);
  const pFar = phi(dmax);
  const mLo = Math.max(1, Math.ceil(Math.min(pNear, pFar) / (2 * Math.PI)));
  const mHi = Math.floor(Math.max(pNear, pFar) / (2 * Math.PI));
  const total = Math.max(0, mHi - mLo + 1);
  const nulls: Null[] = [];
  const mag = (d: number) => abs(twoRay(d, h1, h2, lam, gammaFn).s);
  for (let m = mLo; m <= Math.min(mHi, mLo + count - 1); m++) {
    const dp = solvePhase(2 * Math.PI * m, dmin, dmax, phi);
    if (dp === null) continue;
    const a = solvePhase(2 * Math.PI * m + Math.PI, dmin, dmax, phi) ?? dmin;
    const b = solvePhase(2 * Math.PI * m - Math.PI, dmin, dmax, phi) ?? dmax;
    const found = goldenMin(mag, Math.min(a, b), Math.max(a, b));
    nulls.push({ m, predicted: dp, found, depthDb: twoRay(found, h1, h2, lam, gammaFn).excess });
  }
  return { nulls, total };
}

const deg = (r: number) => (r * 180) / Math.PI;

export const multipathTool: ToolDef = {
  id: 'multipath',
  title: 'Two-ray ground reflection',
  category: 'propagation',
  problem: 'Why does signal strength go up and down with distance or antenna height near the ground?',
  technique: 'Direct plus ground-reflected ray with the complex Fresnel coefficient of real ground, breakpoint, numerically located nulls and height gain',
  keywords: ['two ray', 'ground reflection', 'multipath', 'fresnel coefficient', 'brewster', 'plane earth', 'breakpoint', 'height gain', 'nulls', 'fourth power', 'polarisation', 'permittivity'],
  fields: [
    { kind: 'number', key: 'freq', label: 'Frequency', unit: 'MHz', min: 1, max: 30000, step: 0.001, default: 145 },
    { kind: 'number', key: 'h1', label: 'Transmit antenna height', unit: 'm', min: 0.5, max: 1000, step: 0.1, default: 15 },
    { kind: 'number', key: 'h2', label: 'Receive antenna height', unit: 'm', min: 0.5, max: 1000, step: 0.1, default: 1.5 },
    { kind: 'number', key: 'dmin', label: 'Shortest distance', unit: 'km', min: 0.001, max: 100, step: 0.001, default: 0.05 },
    { kind: 'number', key: 'dmax', label: 'Longest distance', unit: 'km', help: 'Also the distance used for the height-gain curve and the result.', min: 0.01, max: 200, step: 0.001, default: 30 },
    {
      kind: 'select',
      key: 'ground',
      label: 'Ground',
      options: Object.entries(GROUNDS).map(([value, g]) => ({ value, label: `${g.label} (εr ${g.er}, σ ${g.sigma} S/m)` })),
      default: 'average',
    },
    {
      kind: 'select',
      key: 'pol',
      label: 'Polarisation',
      options: [
        { value: 'vertical', label: 'Vertical' },
        { value: 'horizontal', label: 'Horizontal' },
      ],
      default: 'vertical',
    },
  ],
  presets: [
    { name: '2 m base to handheld over average ground', values: { freq: 145, h1: 15, h2: 1.5, dmin: 0.05, dmax: 30, ground: 'average', pol: 'vertical' } },
    { name: '6 GHz microwave hop over the sea', values: { freq: 6000, h1: 50, h2: 50, dmin: 1, dmax: 25, ground: 'sea', pol: 'horizontal' } },
    { name: '900 MHz cell mast to street level', values: { freq: 900, h1: 30, h2: 1.5, dmin: 0.02, dmax: 20, ground: 'city', pol: 'vertical' } },
    { name: '2.4 GHz garden link at 1 m', values: { freq: 2400, h1: 1, h2: 1, dmin: 0.002, dmax: 1, ground: 'wet', pol: 'horizontal' } },
  ],
  run(inp) {
    const r = emptyResult();
    const fMHz = num(inp, 'freq');
    const h1 = num(inp, 'h1');
    const h2 = num(inp, 'h2');
    const dmin = num(inp, 'dmin') * 1000;
    const dmax = num(inp, 'dmax') * 1000;
    if (!(dmax > dmin)) throw new Error('The longest distance must be greater than the shortest distance.');
    const pol = str(inp, 'pol') as Pol;
    const gr = GROUNDS[str(inp, 'ground')] ?? GROUNDS.average!;
    const lam = C0 / (fMHz * 1e6);
    const eps = complexPermittivity(gr.er, gr.sigma, lam);
    const gfn: GammaFn = (psi) => reflection(psi, eps, pol);
    const db = (4 * h1 * h2) / lam;

    const end = twoRay(dmax, h1, h2, lam, gfn);
    const nl = findNulls(dmin, dmax, h1, h2, lam, gfn);
    const pe = planeEarthDb(dmax, h1, h2);
    const horizonKm = 4.12 * (Math.sqrt(h1) + Math.sqrt(h2));
    const lastNull = nl.nulls[0];

    r.metrics.push(
      metric('Excess loss at the far end', end.excess, 'dB', 'relative to free space'),
      metric('Path loss at the far end', end.loss, 'dB'),
      metric('Breakpoint 4h₁h₂/λ', db / 1000, 'km', '', 3),
      metric('Reflection coefficient |Γ|', abs(end.gamma), '', `phase ${fx(deg(arg(end.gamma)), 1)}° at ψ = ${fx(deg(end.psi), 3)}°`, 3),
      metric('Nulls in range', String(nl.total)),
      metric('Last null', lastNull ? lastNull.found / 1000 : NaN, 'km', '', 3),
    );

    const k = (2 * Math.PI) / lam;
    r.steps.push(
      `λ = ${fx(lam, 4)} m; ground ε_c = ε_r − j60σλ = ${fx(gr.er, 1)} − j${fx(-eps.im, 4)}.`,
      `At ${fx(dmax / 1000, 3)} km: direct ray r₁ = ${fx(end.r1, 2)} m, reflected r₂ = ${fx(end.r2, 2)} m, path difference Δ = 4h₁h₂/(r₁+r₂) = ${fx(end.delta, 5)} m = ${fx(end.delta / lam, 4)} λ, grazing angle ψ = atan((h₁+h₂)/d) = ${fx(deg(end.psi), 4)}°.`,
      `${pol === 'horizontal' ? 'Horizontal: Γ = (sin ψ − √(ε_c − cos²ψ)) / (sin ψ + √(ε_c − cos²ψ))' : 'Vertical: Γ = (ε_c sin ψ − √(ε_c − cos²ψ)) / (ε_c sin ψ + √(ε_c − cos²ψ))'} = ${fx(end.gamma.re, 4)} ${end.gamma.im < 0 ? '−' : '+'} j${fx(Math.abs(end.gamma.im), 4)}.`,
      `Field relative to free space S = 1 + Γ(r₁/r₂)e^(−jkΔ), with kΔ = ${fx(k * end.delta, 4)} rad: |S| = ${fx(abs(end.s), 4)}, so the excess loss is −20·log10|S| = ${fx(end.excess, 2)} dB on top of ${fx(end.fsl, 2)} dB free-space loss.`,
      `Breakpoint d_b = 4h₁h₂/λ = 4 × ${fx(h1, 1)} × ${fx(h2, 1)} / ${fx(lam, 4)} = ${fx(db, 1)} m. ${dmax > 3 * db ? `Beyond it the plane-earth law 40·log10 d − 20·log10(h₁h₂) gives ${fx(pe, 2)} dB against ${fx(end.loss, 2)} dB here.` : 'The far end is not far beyond it, so the 40 dB/decade law does not yet apply.'}`,
      nl.total
        ? `Nulls where Φ = kΔ − arg(−Γ) = 2πm: ${nl.total} in range; the last ones at ${nl.nulls.slice(0, 3).map((n) => `${fx(n.found / 1000, 4)} km (m = ${n.m}, ${fx(n.depthDb, 1)} dB deep)`).join(', ')}.`
        : 'The phase difference never reaches a full cycle in this range: no nulls.',
      `Height gain at ${fx(dmax / 1000, 3)} km: with Γ ≈ −1 the first maximum is near h₂ = λd/(4h₁) = ${fx((lam * dmax) / (4 * h1), 2)} m.`,
    );

    // Path loss against distance.
    const ds = logspace(dmin, dmax, 1500);
    const tr = ds.map((d) => twoRay(d, h1, h2, lam, gfn));
    const fsl = ds.map((d) => 20 * Math.log10((4 * Math.PI * Math.hypot(d, h1 - h2)) / lam));
    const peD = ds.filter((d) => d >= db / 3);
    r.charts.push({
      kind: 'xy',
      title: 'Path loss against distance',
      xLabel: 'Distance (km)',
      yLabel: 'Path loss (dB)',
      xLog: true,
      series: [
        { name: 'two-ray', x: ds.map((d) => d / 1000), y: tr.map((t) => t.loss), tone: 0 },
        { name: 'free space (20 dB/decade)', x: ds.map((d) => d / 1000), y: fsl, style: 'dash', tone: 1 },
        ...(peD.length > 1 ? [{ name: 'plane earth (40 dB/decade)', x: peD.map((d) => d / 1000), y: peD.map((d) => planeEarthDb(d, h1, h2)), style: 'dash' as const, tone: 2 }] : []),
      ],
      markers: db >= dmin && db <= dmax ? [{ x: db / 1000, label: 'breakpoint' }] : [],
    });

    // Height gain at dmax.
    const hTop = Math.min(1000, Math.max(3 * h2, 10, (3 * lam * dmax) / (4 * h1)));
    const hs = linspace(0.1, hTop, 1500);
    r.charts.push({
      kind: 'xy',
      title: `Received level against receiver height at ${fx(dmax / 1000, 2)} km`,
      xLabel: 'Receiver height (m)',
      yLabel: 'Level relative to free space (dB)',
      series: [{ name: 'two-ray', x: hs, y: hs.map((h) => -twoRay(dmax, h1, h, lam, gfn).excess) }],
      markers: [{ x: h2, label: 'this receiver' }],
      hlines: [{ y: 0, label: 'free space' }],
    });

    // Reflection coefficient against grazing angle, both polarisations.
    const ps = linspace(0.05, 90, 360);
    const gv = ps.map((p) => reflection((p * Math.PI) / 180, eps, 'vertical'));
    const gh = ps.map((p) => reflection((p * Math.PI) / 180, eps, 'horizontal'));
    const brewster = deg(goldenMin((p) => abs(reflection(p, eps, 'vertical')), 1e-6, Math.PI / 2));
    r.charts.push({
      kind: 'xy',
      title: 'Ground reflection coefficient |Γ|',
      xLabel: 'Grazing angle (°)',
      yLabel: '|Γ|',
      yMin: 0,
      yMax: 1,
      series: [
        { name: 'vertical', x: ps, y: gv.map(abs), tone: 0 },
        { name: 'horizontal', x: ps, y: gh.map(abs), tone: 1 },
      ],
      markers: [{ x: brewster, label: 'pseudo-Brewster' }, ...(deg(end.psi) <= 90 ? [{ x: deg(end.psi), label: 'at far end' }] : [])],
    });
    r.charts.push({
      kind: 'xy',
      title: 'Ground reflection phase',
      xLabel: 'Grazing angle (°)',
      yLabel: 'Phase of Γ (°)',
      series: [
        { name: 'vertical', x: ps, y: gv.map((g) => { const a = deg(arg(g)); return a < -90 ? a + 360 : a; }), tone: 0 },
        { name: 'horizontal', x: ps, y: gh.map((g) => { const a = deg(arg(g)); return a < -90 ? a + 360 : a; }), tone: 1 },
      ],
    });

    if (nl.nulls.length) {
      r.tables.push({
        title: `Farthest ${nl.nulls.length} of ${nl.total} nulls`,
        columns: ['m', 'predicted (km)', 'found (km)', 'depth (dB)'],
        rows: nl.nulls.map((n) => [n.m, fx(n.predicted / 1000, 5), fx(n.found / 1000, 5), fx(n.depthDb, 1)]),
      });
    }

    if (nl.total > 300) r.warnings.push(`${nl.total} nulls in range: the distance plot cannot show them all near the short end; its envelope is still right.`);
    if (dmax / 1000 > horizonKm * 0.5) r.warnings.push(`The far end is beyond half the radio horizon (${fx(horizonKm, 1)} km for these heights): Earth curvature (divergence) and diffraction, ignored by this flat-earth model, start to matter.`);
    if (Math.max(h1, h2) < lam) r.warnings.push('An antenna is less than a wavelength above the ground: the surface wave and the ground\'s effect on the antenna itself are not modelled.');
    if (pol === 'vertical') r.warnings.push(`Vertical polarisation: near ψ = ${fx(brewster, 1)}° the reflection nearly vanishes and the nulls fill in.`);

    r.outputs = { excessDb: end.excess, breakpointKm: db / 1000, freqMHz: fMHz, distKm: dmax / 1000 };
    r.data = {
      ground: gr,
      epsilon: eps,
      gammaAtFarEnd: end.gamma,
      nulls: nl,
      brewsterDeg: brewster,
      lossVsDistance: { km: ds.map((d) => d / 1000), lossDb: tr.map((t) => t.loss) },
    };
    return r;
  },
  method: [
    'Over flat ground the receiver sees the direct ray (length r₁ = √(d² + (h₁−h₂)²)) and a ray reflected from the ground (r₂ = √(d² + (h₁+h₂)²)). Their path difference Δ = r₂ − r₁ = 4h₁h₂/(r₁+r₂) ≈ 2h₁h₂/d sets a phase kΔ. The field relative to free space is S = 1 + Γ(r₁/r₂)e^(−jkΔ), and the path loss is the free-space loss minus 20·log10|S|.',
    'The ground reflection coefficient comes from the Fresnel equations with complex permittivity ε_c = ε_r − j60σλ. Horizontal: Γ_h = (sin ψ − √(ε_c − cos²ψ)) / (sin ψ + √(ε_c − cos²ψ)); vertical: Γ_v = (ε_c sin ψ − √(ε_c − cos²ψ)) / (ε_c sin ψ + √(ε_c − cos²ψ)). At grazing incidence both tend to −1. For vertical polarisation |Γ_v| dips to a minimum at the (pseudo-)Brewster angle, tan ψ_B = 1/√ε_r for lossless ground.',
    'Nulls fall where the two rays arrive in antiphase: Φ = kΔ − arg(−Γ) = 2πm. These are found by bisection on Φ and checked against the true minima of |S| located by golden-section search. Beyond the last null (m = 1) the phase keeps shrinking and, with Γ ≈ −1, |S| ≈ kΔ, so the loss tends to the plane-earth law L = 40·log10 d − 20·log10(h₁h₂): 40 dB per decade instead of 20, independent of frequency. The breakpoint d_b = 4h₁h₂/λ marks the change.',
    'The height-gain curve fixes the distance and moves the receiver: lobes repeat every λd/(2h₁) in height.',
  ],
  limits: [
    'Flat, smooth earth: no curvature, divergence factor or diffraction, so results are best well inside the radio horizon. Rough ground (Rayleigh criterion) reduces the reflection.',
    'Ground constants are typical VHF/UHF values; ε_r and σ change with frequency and moisture (ITU-R P.527).',
    'Isotropic antennas: real antenna patterns weight the two rays differently. No surface wave, which matters for low antennas at HF and below.',
  ],
  references: [
    'ITU-R P.527-6, Electrical characteristics of the surface of the Earth, 2021.',
    'ITU-R P.832-4, World atlas of ground conductivities, 2015.',
    'T. S. Rappaport, Wireless Communications: Principles and Practice, 2nd ed., Prentice Hall 2002, §4.6 (two-ray model).',
    'J. D. Parsons, The Mobile Radio Propagation Channel, 2nd ed., Wiley 2000, ch. 2.',
  ],
  chains: [
    { to: 'link', label: 'Use this ground-reflection loss in a link budget', map: (o) => ({ freq: o.freqMHz!, dist: Number(o.distKm!.toFixed(3)), extra: Number(o.excessDb!.toFixed(2)) }) },
  ],
};
