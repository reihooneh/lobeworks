// Tool: phased linear array with uniform, Dolph–Chebyshev or cosine taper.
//
// Geometry: N elements on the z axis at z_n = n·d (n = 0 … N−1). Angles α are
// measured from broadside (the xy plane) toward +z, so u = sin α = cos θ. The
// pattern is a figure of revolution about the z axis, which makes the
// directivity a one-dimensional integral over u. The optional element is a
// half-wave dipole parallel to the array axis (a collinear column, as in a
// base-station antenna with electrical tilt), whose pattern
// cos(π/2·sin α)/cos α peaks at broadside.
import { num, str } from '../core/validate.js';
import { chebT } from '../core/special.js';
import { fx, metric } from './common.js';
import { emptyResult, type ToolDef } from './types.js';

const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;

export type Taper = 'uniform' | 'chebyshev' | 'cosine';
export type ElementKind = 'iso' | 'dipole';

/** Dolph–Chebyshev weights by sampling T_{N−1}(x0 cos(ψ/2)) at ψ_k = 2πk/N and inverting the DFT (exact). */
export function chebyshevWeights(N: number, sllDb: number): { w: number[]; x0: number; R: number } {
  const R = 10 ** (sllDb / 20);
  if (N < 2) return { w: [1], x0: 1, R };
  const x0 = Math.cosh(Math.acosh(R) / (N - 1));
  const cN = (N - 1) / 2;
  const samples: number[] = [];
  for (let k = 0; k < N; k++) samples.push(chebT(N - 1, x0 * Math.cos((Math.PI * k) / N)));
  const w: number[] = [];
  for (let n = 0; n < N; n++) {
    let re = 0;
    for (let k = 0; k < N; k++) re += samples[k]! * Math.cos(((n - cN) * 2 * Math.PI * k) / N);
    w.push(re / N);
  }
  const mx = Math.max(...w.map(Math.abs));
  return { w: w.map((v) => v / mx), x0, R };
}

export function taperWeights(N: number, taper: Taper, sllDb: number): number[] {
  if (taper === 'chebyshev') return chebyshevWeights(N, sllDb).w;
  if (taper === 'cosine') {
    const c = (N - 1) / 2;
    const w = Array.from({ length: N }, (_, n) => Math.cos((Math.PI * (n - c)) / N));
    const mx = Math.max(...w);
    return w.map((v) => v / mx);
  }
  return Array<number>(N).fill(1);
}

/** Element field pattern versus u = sin α. */
export const elementField = (kind: ElementKind, u: number): number => {
  if (kind === 'iso') return 1;
  const s2 = 1 - u * u;
  if (s2 <= 1e-14) return 0;
  return Math.cos((Math.PI / 2) * u) / Math.sqrt(s2);
};

/** |AF(u)| for real amplitudes w with progressive phase steering toward u0. */
export function arrayFactor(w: number[], dl: number, u0: number, u: number): number {
  const kd = 2 * Math.PI * dl;
  let re = 0;
  let im = 0;
  for (let n = 0; n < w.length; n++) {
    const p = n * kd * (u - u0);
    re += w[n]! * Math.cos(p);
    im += w[n]! * Math.sin(p);
  }
  return Math.hypot(re, im);
}

/** Directivity by Simpson integration over u = cos θ ∈ [−1, 1] (the pattern is symmetric about the array axis). */
export function directivity(w: number[], dl: number, u0: number, kind: ElementKind, fmax: number): { d: number; intervals: number } {
  let M = Math.max(2000, Math.ceil(64 * w.length * dl));
  if (M % 2) M++;
  const h = 2 / M;
  let s = 0;
  for (let i = 0; i <= M; i++) {
    const u = -1 + i * h;
    const f = arrayFactor(w, dl, u0, u) * elementField(kind, u);
    const c = i === 0 || i === M ? 1 : i % 2 ? 4 : 2;
    s += c * f * f;
  }
  const integral = (s * h) / 3;
  return { d: (2 * fmax * fmax) / integral, intervals: M };
}

/** Closed form for isotropic elements (used by the tests as an independent check). */
export function directivityIsoExact(w: number[], dl: number, u0: number): number {
  const kd = 2 * Math.PI * dl;
  let num0 = 0;
  for (const v of w) num0 += v;
  let den = 0;
  for (let m = 0; m < w.length; m++)
    for (let n = 0; n < w.length; n++) {
      const p = m - n;
      const x = p * kd;
      const sinc = p === 0 ? 1 : Math.sin(x) / x;
      den += w[m]! * w[n]! * Math.cos(x * u0) * sinc;
    }
  return (num0 * num0) / den;
}

export interface PatternMeasure {
  peakDeg: number;
  peakField: number;
  hpbwDeg: number;
  sllDb: number; // highest sidelobe, dB relative to peak (excluding grating lobes)
  sidelobesDb: number[]; // all sidelobe peaks (excluding grating lobes) in [−90, 90]
  gratingU: number[]; // u positions of grating lobes in visible space
  gratingDb: number[];
}

/** Measure peak, beamwidth and sidelobes numerically on a fine grid over the full circle. */
export function measure(w: number[], dl: number, steerDeg: number, kind: ElementKind): PatternMeasure {
  const N = w.length;
  const u0 = Math.sin(steerDeg * D2R);
  const bwEst = 50 / Math.max(1, N * dl); // rough beamwidth in degrees
  const M = Math.min(72000, Math.max(7200, Math.ceil((360 / bwEst) * 60)));
  const step = 360 / M;
  const F = new Float64Array(M);
  const ang = (i: number) => -180 + i * step;
  for (let i = 0; i < M; i++) {
    const u = Math.sin(ang(i) * D2R);
    F[i] = arrayFactor(w, dl, u0, u) * Math.abs(elementField(kind, u));
  }
  const at = (i: number) => F[((i % M) + M) % M]!;
  // Peak within [−90, 90] (the mirror at 180° − α has the same value).
  let ip = Math.round((-90 + 180) / step);
  const iEnd = Math.round((90 + 180) / step);
  // Equal-height grating lobes tie with the main beam: prefer the one nearest the steering angle.
  for (let i = ip; i <= iEnd; i++) {
    const tie = Math.abs(F[i]! - F[ip]!) <= 1e-9 * F[ip]!;
    if ((F[i]! > F[ip]! && !tie) || (tie && Math.abs(ang(i) - steerDeg) < Math.abs(ang(ip) - steerDeg))) ip = i;
  }
  // Parabolic refinement of the peak.
  const y0 = at(ip - 1);
  const y1 = at(ip);
  const y2 = at(ip + 1);
  const den = y0 - 2 * y1 + y2;
  const off = den < 0 ? (0.5 * (y0 - y2)) / den : 0;
  const peakDeg = ang(ip) + off * step;
  const peakField = Math.max(y1, y1 - 0.25 * (y0 - y2) * off);
  // Half-power crossings.
  const half = peakField / Math.SQRT2;
  const cross = (dir: number): number => {
    for (let k = 1; k < M; k++) {
      const a = at(ip + dir * (k - 1));
      const b = at(ip + dir * k);
      if (b <= half) return (k - 1 + (a - half) / (a - b)) * step;
    }
    return 180;
  };
  const hpbwDeg = cross(-1) + cross(1);
  // Main-lobe extent: walk down to the first minimum on each side.
  let kl = 1;
  while (kl < M / 2 && at(ip - kl - 1) < at(ip - kl)) kl++;
  let kr = 1;
  while (kr < M / 2 && at(ip + kr + 1) < at(ip + kr)) kr++;
  const lo = ip - kl;
  const hi = ip + kr;
  // Grating lobes: u_m = u0 + m/d in visible space, m ≠ 0.
  const gratingU: number[] = [];
  for (let m = -Math.ceil(2 * dl) - 1; m <= Math.ceil(2 * dl) + 1; m++) {
    if (m === 0) continue;
    const um = u0 + m / dl;
    if (um >= -1 && um <= 1) gratingU.push(um);
  }
  const uPeak = Math.sin(peakDeg * D2R);
  const halfNullU = Math.abs(Math.sin(ang(hi) * D2R) - uPeak) + Math.abs(uPeak - Math.sin(ang(lo) * D2R));
  const excl = Math.max(0.5 * halfNullU, 1 / (N * dl));
  const gratingDb = gratingU.map((ug) => 20 * Math.log10(Math.max(1e-15, arrayFactor(w, dl, u0, ug) * Math.abs(elementField(kind, ug)) / peakField)));
  const sidelobesDb: number[] = [];
  const i90a = Math.round((-90 + 180) / step);
  const i90b = Math.round((90 + 180) / step);
  for (let i = i90a; i <= i90b; i++) {
    if (i >= lo && i <= hi) continue;
    const v = F[i]!;
    const l = at(i - 1);
    const r = at(i + 1);
    if (!(v >= l && v >= r && (v > l || v > r))) continue;
    if (v <= peakField * 1e-12) continue;
    const u = Math.sin(ang(i) * D2R);
    if (gratingU.some((ug) => Math.abs(u - ug) < excl)) continue;
    const d2 = l - 2 * v + r;
    const o = d2 < 0 ? (0.5 * (l - r)) / d2 : 0;
    const vv = Math.max(v, v - 0.25 * (l - r) * o);
    sidelobesDb.push(20 * Math.log10(vv / peakField));
  }
  const sllDb = sidelobesDb.length ? Math.max(...sidelobesDb) : -Infinity;
  return { peakDeg, peakField, hpbwDeg, sllDb, sidelobesDb, gratingU, gratingDb };
}

const wrapDeg = (p: number): number => {
  let x = ((p + 180) % 360 + 360) % 360 - 180;
  if (x <= -180) x += 360;
  return x;
};

export const arrayTool: ToolDef = {
  id: 'array',
  title: 'Phased array & Dolph–Chebyshev synthesis',
  category: 'antennas',
  problem: 'How do I steer a beam with N elements and keep the sidelobes below a chosen level?',
  technique: 'Array factor with progressive phase, exact Dolph–Chebyshev weights by inverse DFT, numerical directivity over the sphere',
  keywords: ['phased array', 'array factor', 'beam steering', 'chebyshev', 'dolph', 'sidelobe', 'taper', 'grating lobe', 'beamwidth', 'directivity', 'collinear', 'tilt'],
  fields: [
    { kind: 'number', key: 'n', label: 'Elements', min: 2, max: 64, integer: true, default: 8 },
    { kind: 'number', key: 'd', label: 'Spacing', unit: 'λ', min: 0.1, max: 2, step: 0.01, default: 0.5 },
    { kind: 'number', key: 'steer', label: 'Steer angle from broadside', unit: '°', min: -80, max: 80, step: 0.5, default: 0 },
    {
      kind: 'select',
      key: 'taper',
      label: 'Amplitude taper',
      options: [
        { value: 'uniform', label: 'Uniform' },
        { value: 'chebyshev', label: 'Dolph–Chebyshev (equal sidelobes)' },
        { value: 'cosine', label: 'Cosine' },
      ],
      default: 'chebyshev',
    },
    { kind: 'number', key: 'sll', label: 'Sidelobe level (Chebyshev)', unit: 'dB below peak', min: 13, max: 60, step: 0.5, default: 30 },
    {
      kind: 'select',
      key: 'element',
      label: 'Element',
      options: [
        { value: 'iso', label: 'Isotropic' },
        { value: 'dipole', label: 'Half-wave dipole along the array axis (collinear)' },
      ],
      default: 'iso',
    },
  ],
  presets: [
    { name: 'Eight elements, uniform, broadside', values: { n: 8, d: 0.5, steer: 0, taper: 'uniform', sll: 30, element: 'iso' } },
    { name: 'Sixteen elements, −30 dB Chebyshev, steered 20°', values: { n: 16, d: 0.5, steer: 20, taper: 'chebyshev', sll: 30, element: 'iso' } },
    { name: 'Base-station column, 8 dipoles, 6° down-tilt', values: { n: 8, d: 0.75, steer: -6, taper: 'chebyshev', sll: 22, element: 'dipole' } },
    { name: '32-element radar row, cosine taper, 45° scan', values: { n: 32, d: 0.5, steer: 45, taper: 'cosine', sll: 30, element: 'iso' } },
    { name: 'Grating lobe: 1 λ spacing steered 30°', values: { n: 8, d: 1, steer: 30, taper: 'uniform', sll: 30, element: 'iso' } },
  ],
  run(inp) {
    const r = emptyResult();
    const N = num(inp, 'n');
    const dl = num(inp, 'd');
    const steer = num(inp, 'steer');
    const taper = str(inp, 'taper') as Taper;
    const sll = num(inp, 'sll');
    const kind = str(inp, 'element') as ElementKind;
    const u0 = Math.sin(steer * D2R);
    const kd = 2 * Math.PI * dl;
    const beta = -kd * u0; // progressive phase per element (rad)
    const cheb = taper === 'chebyshev' ? chebyshevWeights(N, sll) : null;
    const w = taperWeights(N, taper, sll);
    const m = measure(w, dl, steer, kind);
    const dir = directivity(w, dl, u0, kind, m.peakField);
    const dDbi = 10 * Math.log10(dir.d);
    const sumW = w.reduce((a, b) => a + b, 0);
    const eff = (sumW * sumW) / (N * w.reduce((a, b) => a + b * b, 0));
    const dMax = 1 / (1 + Math.abs(u0));
    const grating = dl >= dMax;

    r.metrics.push(
      metric('Beam direction', m.peakDeg, '°', `asked for ${fx(steer, 1)}°`, 2),
      metric('Half-power beamwidth', m.hpbwDeg, '°'),
      metric('Highest sidelobe', m.sllDb, 'dB', m.gratingU.length ? 'grating lobes excluded' : 'relative to the beam peak'),
      metric('Directivity', dDbi, 'dBi', `${fx(dir.d, 1)} × isotropic`),
      metric('Taper efficiency', eff * 100, '%', 'array gain vs uniform', 1),
      metric('Grating-lobe-free spacing', dMax, 'λ', grating ? `exceeded (d = ${fx(dl, 2)} λ)` : 'satisfied', 3),
    );
    r.steps.push(
      `Electrical spacing kd = 2π·d/λ = 2π·${fx(dl, 3)} = ${fx(kd, 4)} rad. Element n sits at z = n·d; the pattern depends on u = sin α (α from broadside).`,
      `Steering toward ${fx(steer, 1)}°: u₀ = sin(${fx(steer, 1)}°) = ${fx(u0, 4)}, so each element lags the previous by β = −kd·u₀ = ${fx(beta * R2D, 2)}°.`,
      cheb
        ? `Dolph–Chebyshev: R = 10^(${fx(sll, 1)}/20) = ${fx(cheb.R, 3)}, x₀ = cosh(acosh R / (N−1)) = cosh(${fx(Math.acosh(cheb.R), 4)}/${N - 1}) = ${fx(cheb.x0, 5)}. Sampled T_${N - 1}(x₀ cos(ψ/2)) at ψ_k = 2πk/${N} and inverted the DFT: edge weight ${fx(w[0]!, 4)}, centre ${fx(w[Math.floor((N - 1) / 2)]!, 4)} (normalised to 1).`
        : taper === 'cosine'
          ? `Cosine taper w_n = cos(π(n − ${fx((N - 1) / 2, 1)})/${N}): edge ${fx(w[0]!, 4)}, centre ${fx(w[Math.floor((N - 1) / 2)]!, 4)}.`
          : `Uniform weights w_n = 1 for all ${N} elements.`,
      `AF(u) = |Σ w_n e^{j n kd (u − u₀)}|${kind === 'dipole' ? ' × cos(π/2·u)/√(1−u²) for the dipole' : ''}, evaluated on a fine grid around the circle: peak at ${fx(m.peakDeg, 2)}°, −3 dB beamwidth ${fx(m.hpbwDeg, 2)}°, highest sidelobe ${fx(m.sllDb, 2)} dB.`,
      `Grating lobes appear where kd(u − u₀) = 2πm: none while d/λ < 1/(1 + |sin α₀|) = ${fx(dMax, 3)}. Here d/λ = ${fx(dl, 3)}: ${m.gratingU.length ? `grating lobe(s) at ${m.gratingU.map((u) => `${fx(Math.asin(u) * R2D, 1)}°`).join(', ')}` : grating ? 'at the limit, a grating lobe is just entering at endfire' : 'none'}.`,
      `Directivity D = 2|F|²_max / ∫₋₁¹ |F(u)|² du by Simpson's rule with ${dir.intervals} intervals: D = ${fx(dir.d, 2)} = ${fx(dDbi, 2)} dBi.`,
    );

    // Patterns for the charts.
    const floor = -Math.min(80, Math.max(40, (taper === 'chebyshev' ? sll : 30) + 20));
    const pdb = (a: number) => {
      const u = Math.sin(a * D2R);
      const f = arrayFactor(w, dl, u0, u) * Math.abs(elementField(kind, u));
      return Math.max(floor, 20 * Math.log10(Math.max(f, 1e-12) / m.peakField));
    };
    const npPolar = Math.min(7201, Math.max(721, Math.ceil(N * dl * 60)));
    const polarAng = Array.from({ length: npPolar }, (_, i) => -180 + (360 * i) / (npPolar - 1));
    const npXY = Math.min(7201, Math.max(901, Math.ceil(N * dl * 40)));
    const xyAng = Array.from({ length: npXY }, (_, i) => -90 + (180 * i) / (npXY - 1));
    const phases = w.map((_, n) => wrapDeg(n * beta * R2D));
    r.charts.push(
      { kind: 'polar', title: 'Pattern in a plane through the array axis (0° = broadside, 90° = along +z)', floorDb: floor, series: [{ name: 'pattern', angleDeg: polarAng, db: polarAng.map(pdb) }] },
      {
        kind: 'xy',
        title: 'Pattern versus angle from broadside',
        xLabel: 'Angle α (°)',
        yLabel: 'Relative level (dB)',
        yMin: floor,
        yMax: 0,
        series: [{ name: 'pattern', x: xyAng, y: xyAng.map(pdb) }],
        markers: [{ x: steer, label: 'steer' }],
        hlines: Number.isFinite(m.sllDb) ? [{ y: m.sllDb, label: `${fx(m.sllDb, 1)} dB` }, { y: -3, label: '−3 dB' }] : [{ y: -3, label: '−3 dB' }],
      },
      { kind: 'bar', title: 'Excitation amplitudes (normalised)', yLabel: 'Amplitude', bars: w.map((v, n) => ({ label: String(n + 1), value: Number(v.toFixed(5)) })) },
      {
        kind: 'xy',
        title: 'Excitation phase of each element',
        xLabel: 'Element',
        yLabel: 'Phase (°)',
        yMin: -180,
        yMax: 180,
        series: [{ name: 'phase', x: w.map((_, n) => n + 1), y: phases, style: 'points', tone: 1 }],
      },
    );
    r.tables.push({
      title: 'Element excitations',
      columns: ['Element', 'Position (λ)', 'Amplitude', 'Amplitude (dB)', 'Phase (°)'],
      rows: w.map((v, n) => [n + 1, fx(n * dl, 3), fx(v, 4), fx(20 * Math.log10(Math.max(v, 1e-12)), 2), fx(phases[n]!, 1)]),
    });

    if (m.gratingU.length || grating)
      r.warnings.push(`Grating lobe: with d = ${fx(dl, 2)} λ steered to ${fx(steer, 1)}°, spacing must stay below ${fx(dMax, 3)} λ to keep a second full-strength beam out of visible space${m.gratingU.length ? ` (lobe at ${m.gratingU.map((u) => `${fx(Math.asin(u) * R2D, 1)}°, ${fx(m.gratingDb[m.gratingU.indexOf(u)]!, 1)} dB`).join('; ')})` : ''}.`);
    if (cheb && N > 2 && w[0]! > w[1]! + 1e-9) r.warnings.push('Chebyshev edge elements are driven harder than their neighbours ("edge spikes"); with this many elements and this sidelobe level a Taylor distribution is more practical.');
    if (kind === 'dipole' && dl < 0.5) r.warnings.push('Collinear half-wave dipoles closer than 0.5 λ would overlap; the element pattern is applied, but such an array cannot be built this way.');
    if (Math.abs(m.peakDeg - steer) > 1) r.warnings.push(`The beam peak (${fx(m.peakDeg, 1)}°) is pulled away from the steering angle by the element pattern or by the beam reaching endfire.`);
    r.warnings.push('Mutual coupling between elements is ignored: every element is assumed to radiate its isolated pattern with exactly the excitation shown.');

    r.outputs = { directivityDbi: dDbi, gainDbi: dDbi, hpbwDeg: m.hpbwDeg, sllDb: m.sllDb, peakDeg: m.peakDeg, n: N, spacing: dl };
    r.data = { weights: w, phasesDeg: phases, betaDeg: beta * R2D, chebyshev: cheb, measure: m, directivity: dir.d, taperEfficiency: eff };
    return r;
  },
  method: [
    'The N elements lie on the z axis, spaced d. Looking in a direction at angle α from broadside, the path difference between neighbours is d·sin α, so the array factor is AF(u) = Σ w_n e^{j n kd (u − u₀)} with u = sin α and k = 2π/λ. Feeding element n with phase β·n, β = −kd·sin α₀, makes every term add in phase at α₀: that is the steering.',
    'Dolph–Chebyshev synthesis makes AF equal to the Chebyshev polynomial T_{N−1}(x₀ cos(ψ/2)), ψ = kd(u − u₀). For |x₀ cos(ψ/2)| ≤ 1 the polynomial ripples between ±1, giving equal sidelobes; the main beam reaches T_{N−1}(x₀) = R, so x₀ = cosh(acosh(R)/(N−1)) with R = 10^(SLL/20). Because AF is a trigonometric polynomial with exactly N coefficients, sampling it at ψ_k = 2πk/N and taking the inverse DFT gives the weights exactly. The cosine taper w_n = cos(π(n − (N−1)/2)/N) is offered as a simpler, Taylor-like alternative with lower far-out sidelobes.',
    'Everything reported is measured on the computed pattern, not taken from formulas: the peak is refined by a parabola through the three highest samples, the beamwidth by interpolating the −3 dB crossings, and sidelobes are the local maxima outside the main lobe (grating lobes, at u = u₀ + mλ/d, are listed separately). Grating lobes stay out of visible space while d/λ < 1/(1 + |sin α₀|).',
    'The pattern is a figure of revolution about the array axis, so the directivity reduces to D = 4π|F|²_max / (2π ∫₋₁¹ |F(u)|² du), integrated by Simpson\'s rule with at least 64 points per unit of N·d/λ. For isotropic elements the tests compare it with the closed form D = |Σw|² / Σ_m Σ_n w_m w_n cos(p·kd·u₀) sin(p·kd)/(p·kd), p = m − n.',
  ],
  limits: [
    'Ideal elements with no mutual coupling: real arrays need the active element pattern and impedance, which change with scan angle.',
    'Phase is applied as a fixed progressive shift, so it steers exactly only at the design frequency (beam squint across a band is not shown).',
    'Linear arrays only; the dipole option is a collinear column (dipoles along the array axis). Directivity assumes lossless, perfectly matched elements, so gain here equals directivity.',
    'Dolph–Chebyshev weights for large N and high sidelobe ratios grow spikes at the edge elements; Taylor (n̄) synthesis is the practical alternative and is not included.',
  ],
  references: [
    'C. L. Dolph, "A Current Distribution for Broadside Arrays Which Optimizes the Relationship Between Beam Width and Side-Lobe Level", Proc. IRE 34(6), 1946, pp. 335–348.',
    'C. A. Balanis, Antenna Theory: Analysis and Design, 4th ed., Wiley 2016, §6.3–6.8 (uniform and Dolph–Tschebyscheff arrays).',
    'R. J. Mailloux, Phased Array Antenna Handbook, 3rd ed., Artech House 2017, ch. 2–3.',
    'R. C. Hansen, Phased Array Antennas, 2nd ed., Wiley 2009, ch. 3.',
  ],
  chains: [{ to: 'link', label: 'Use this directivity as antenna gain in a link budget', map: (o) => ({ gtx: Number(o.gainDbi!.toFixed(2)) }) }],
};
