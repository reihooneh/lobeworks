// Tool: single-stub and multisection quarter-wave transformer matching.
import { abs, c, gamma, inv, type Complex } from '../core/complex.js';
import { cascade, losslessLine, shuntY, zinAbcd, linePath, shuntArc, zfmt, type Abcd } from '../core/linekit.js';
import { chebT } from '../core/special.js';
import { num, str } from '../core/validate.js';
import { fx, linspace, metric } from './common.js';
import { emptyResult, type ToolDef, type Series } from './types.js';

const C0 = 299792458;

export interface StubSolution {
  d: number; // distance from load, wavelengths
  l: number; // stub length, wavelengths
  b: number; // susceptance to cancel (S) at the stub point
}

/** Single shunt stub (Pozar §5.2): both solutions for an open or short stub. */
export function stubSolutions(zl: Complex, z0: number, kind: 'open' | 'short'): StubSolution[] {
  const { re: R, im: X } = zl;
  const ts: number[] = [];
  if (Math.abs(R - z0) < 1e-12 * z0) {
    ts.push(-X / (2 * z0));
    ts.push(Infinity);
  } else {
    const root = Math.sqrt((R * ((z0 - R) ** 2 + X * X)) / z0);
    ts.push((X + root) / (R - z0), (X - root) / (R - z0));
  }
  const y0 = 1 / z0;
  return ts.map((t) => {
    const d = !Number.isFinite(t) ? 0.25 : t >= 0 ? Math.atan(t) / (2 * Math.PI) : (Math.PI + Math.atan(t)) / (2 * Math.PI);
    const z = zinAbcd(losslessLine(z0, 2 * Math.PI * d), zl);
    const b = inv(z).im;
    let l = kind === 'open' ? -Math.atan(b / y0) / (2 * Math.PI) : Math.atan(y0 / b) / (2 * Math.PI);
    if (kind === 'short' && b === 0) l = 0.25;
    if (l < 0) l += 0.5;
    return { d, l, b };
  });
}

/** Binomial transformer impedances (Pozar §5.6, ln approximation): Z_1..Z_N from the z0 side. */
export function binomialZ(z0: number, rl: number, n: number): number[] {
  const out: number[] = [];
  let lnz = Math.log(z0);
  const lr = Math.log(rl / z0);
  let binom = 1;
  for (let k = 0; k < n; k++) {
    lnz += 2 ** -n * binom * lr;
    out.push(Math.exp(lnz));
    binom = (binom * (n - k)) / (k + 1);
  }
  return out;
}

/** Power-basis coefficients of T_n(x). */
function chebPoly(n: number): number[] {
  let a = [1];
  let b = [0, 1];
  if (n === 0) return a;
  for (let m = 1; m < n; m++) {
    const nx = new Array<number>(b.length + 1).fill(0);
    b.forEach((v, i) => (nx[i + 1]! += 2 * v));
    a.forEach((v, i) => (nx[i]! -= v));
    a = b;
    b = nx;
  }
  return b;
}

/**
 * Chebyshev transformer (Pozar §5.7): sec θm from T_N(sec θm) = |ln(Z_L/Z0)|/(2Γm), then the cosine-series
 * coefficients of T_N(sec θm cos θ) give the section reflection coefficients Γ_n and Z_{n+1} = Z_n e^{2Γ_n}.
 */
export function chebyshevDesign(z0: number, rl: number, n: number, gm: number): { z: number[]; secm: number; thetaM: number; refl: number[] } {
  const lr = Math.log(rl / z0);
  const ratio = Math.abs(lr) / (2 * gm);
  if (ratio <= 1) throw new Error(`The ripple level Γm = ${gm} is larger than this load's own mismatch; no transformer is needed (or lower Γm).`);
  const secm = Math.cosh(Math.acosh(ratio) / n);
  const A = Math.sign(lr) * gm;
  // Expand T_N(x cosθ) = Σ p_m x^m cos^m θ into Σ c_k cos kθ.
  const p = chebPoly(n);
  const ck = new Array<number>(n + 1).fill(0);
  const binom = (a: number, b: number) => {
    let r = 1;
    for (let i = 1; i <= b; i++) r = (r * (a - b + i)) / i;
    return r;
  };
  p.forEach((pm, m) => {
    if (!pm) return;
    const s = pm * secm ** m;
    for (let j = 0; j <= m; j++) {
      // cos^m = 2^{-m} Σ_j C(m,j) cos((m−2j)θ), folding negative k onto positive.
      const k = Math.abs(m - 2 * j);
      ck[k]! += (s * binom(m, j)) / 2 ** m;
    }
  });
  // Γ(θ) e^{jNθ} = 2 Σ_{n<N/2} Γ_n cos((N−2n)θ) [+ Γ_{N/2}]  =  A Σ c_k cos kθ.
  const refl = new Array<number>(n + 1).fill(0);
  for (let i = 0; i <= n; i++) {
    const k = Math.abs(n - 2 * i);
    refl[i] = k === 0 ? A * ck[0]! : (A * ck[k]!) / 2;
  }
  const z: number[] = [];
  let lnz = Math.log(z0);
  for (let i = 0; i < n; i++) {
    lnz += 2 * refl[i]!;
    z.push(Math.exp(lnz));
  }
  return { z, secm, thetaM: Math.acos(1 / secm), refl };
}

/** Response of a cascade at normalised frequency fn = f/f0. Sections listed source → load as [Zc, θ at f0]. */
function chainGamma(sections: [number, number][], stub: { pos: number; len: number; kind: 'open' | 'short' } | null, zl: Complex, z0: number, fn: number): Complex {
  const parts: Abcd[] = [];
  if (stub) {
    const bl = 2 * Math.PI * stub.len * fn;
    const y = stub.kind === 'open' ? c(0, Math.tan(bl) / z0) : c(0, -1 / (z0 * Math.tan(bl)));
    parts.push(shuntY(y), losslessLine(z0, 2 * Math.PI * stub.pos * fn));
  }
  for (const [zc, th] of sections) parts.push(losslessLine(zc, th * fn));
  return gamma(zinAbcd(cascade(parts), zl), z0);
}

/** Fractional bandwidth (Δf/f0) of the contiguous region around fn = 1 where |Γ| ≤ gm. */
function measuredBw(fn: number[], mag: number[], gm: number): number {
  let i0 = 0;
  for (let i = 1; i < fn.length; i++) if (Math.abs(fn[i]! - 1) < Math.abs(fn[i0]! - 1)) i0 = i;
  if (mag[i0]! > gm) return 0;
  const cross = (i: number, j: number) => fn[i]! + ((gm - mag[i]!) * (fn[j]! - fn[i]!)) / (mag[j]! - mag[i]!);
  let lo = fn[0]!;
  for (let i = i0; i > 0; i--)
    if (mag[i - 1]! > gm) {
      lo = cross(i, i - 1);
      break;
    }
  let hi = fn[fn.length - 1]!;
  for (let i = i0; i < fn.length - 1; i++)
    if (mag[i + 1]! > gm) {
      hi = cross(i, i + 1);
      break;
    }
  return hi - lo;
}

export const stubTool: ToolDef = {
  id: 'stub',
  title: 'Stubs & transformers',
  category: 'lines',
  problem: 'Match with pieces of line only (PCB or coax), no lumped parts.',
  technique: 'Single shunt stub, quarter-wave, binomial and Chebyshev multisection transformers, checked by ABCD cascade',
  keywords: ['stub', 'single stub', 'quarter wave transformer', 'binomial', 'chebyshev', 'multisection', 'distributed matching', 'microstrip match'],
  fields: [
    { kind: 'number', key: 'freq', label: 'Design frequency', unit: 'MHz', min: 1, max: 100000, step: 1, default: 2000 },
    { kind: 'number', key: 'zr', label: 'Load resistance', unit: 'Ω', min: 1, max: 2000, step: 0.1, default: 60 },
    { kind: 'number', key: 'zx', label: 'Load reactance', unit: 'Ω', min: -2000, max: 2000, step: 0.1, default: -80 },
    { kind: 'number', key: 'z0', label: 'Line impedance', unit: 'Ω', min: 10, max: 300, step: 0.1, default: 50 },
    {
      kind: 'select',
      key: 'method',
      label: 'Method',
      options: [
        { value: 'stub-open', label: 'Single shunt stub, open' },
        { value: 'stub-short', label: 'Single shunt stub, shorted' },
        { value: 'qw', label: 'Quarter-wave transformer' },
        { value: 'binomial', label: 'Binomial multisection' },
        { value: 'chebyshev', label: 'Chebyshev multisection' },
      ],
      default: 'stub-open',
    },
    { kind: 'number', key: 'sections', label: 'Sections', min: 1, max: 7, integer: true, default: 3, help: 'Binomial and Chebyshev only.' },
    { kind: 'number', key: 'gammaMax', label: 'Allowed |Γ| (Γm)', min: 0.01, max: 0.3, step: 0.005, default: 0.05, help: 'Sets the Chebyshev ripple and the edge used to measure bandwidth.' },
  ],
  presets: [
    { name: 'Pozar Ex. 5.2: open stub, 60 − j80 Ω at 2 GHz', values: { freq: 2000, zr: 60, zx: -80, z0: 50, method: 'stub-open', sections: 1, gammaMax: 0.05 } },
    { name: 'Pozar Ex. 5.6: 3-section binomial, 50 Ω load on 100 Ω line', values: { freq: 1000, zr: 50, zx: 0, z0: 100, method: 'binomial', sections: 3, gammaMax: 0.05 } },
    { name: 'Pozar Ex. 5.7: 3-section Chebyshev, 100 Ω to 50 Ω', values: { freq: 1000, zr: 100, zx: 0, z0: 50, method: 'chebyshev', sections: 3, gammaMax: 0.05 } },
    { name: '2.4 GHz patch edge (200 Ω) via quarter-wave', values: { freq: 2450, zr: 200, zx: 0, z0: 50, method: 'qw', sections: 1, gammaMax: 0.1 } },
    { name: 'Shorted stub for a 5.8 GHz load (20 + j35 Ω)', values: { freq: 5800, zr: 20, zx: 35, z0: 50, method: 'stub-short', sections: 1, gammaMax: 0.1 } },
  ],
  run(inp) {
    const r = emptyResult();
    const fMHz = num(inp, 'freq');
    const zl = c(num(inp, 'zr'), num(inp, 'zx'));
    const z0 = num(inp, 'z0');
    const method = str(inp, 'method');
    const nSec = num(inp, 'sections');
    const gm = num(inp, 'gammaMax');
    const lam0 = C0 / (fMHz * 1e6);
    const mm = (wl: number) => `${fx(wl * lam0 * 1000, 2)} mm`;
    const fn = linspace(0.005, 2, 800);
    const gl = gamma(zl, z0);
    const curves: { name: string; re: number[]; im: number[]; tone?: number }[] = [];
    const series: Series[] = [];
    let bwFrac = 0;
    let theoryBw = NaN;

    r.steps.push(`Load Z_L = ${zfmt(zl)} Ω on a ${z0} Ω line: Γ_L = ${zfmt(gl, 4)}, |Γ_L| = ${fx(abs(gl), 4)}. Free-space λ at ${fx(fMHz, 1)} MHz = ${fx(lam0 * 1000, 2)} mm (multiply lengths by the line's velocity factor).`);

    if (method === 'stub-open' || method === 'stub-short') {
      const kind = method === 'stub-open' ? 'open' : 'short';
      const sols = stubSolutions(zl, z0, kind);
      r.steps.push(
        `Pozar §5.2: t = tan βd = [X_L ± √(R_L((Z0 − R_L)² + X_L²)/Z0)]/(R_L − Z0) gives d₁ = ${fx(sols[0]!.d, 4)} λ and d₂ = ${fx(sols[1]!.d, 4)} λ from the load.`,
        `At those points Y = Y0 + jB with B = ${fx(sols[0]!.b * 1000, 3)} mS and ${fx(sols[1]!.b * 1000, 3)} mS (Y0 = ${fx(1000 / z0, 3)} mS).`,
        kind === 'open'
          ? `An open stub has Y = jY0 tan βl, so l = −(1/2π) tan⁻¹(B/Y0): l₁ = ${fx(sols[0]!.l, 4)} λ, l₂ = ${fx(sols[1]!.l, 4)} λ.`
          : `A shorted stub has Y = −jY0 cot βl, so l = (1/2π) tan⁻¹(Y0/B): l₁ = ${fx(sols[0]!.l, 4)} λ, l₂ = ${fx(sols[1]!.l, 4)} λ.`,
      );
      const rows: (string | number)[][] = [];
      sols.forEach((s, i) => {
        const g = fn.map((f) => abs(chainGamma([], { pos: s.d, len: s.l, kind }, zl, z0, f)));
        const bw = measuredBw(fn, g, gm);
        if (i === 0 || bw > bwFrac) bwFrac = Math.max(bwFrac, bw);
        series.push({ name: `solution ${i + 1} (built)`, x: fn, y: g, tone: i });
        const p1 = linePath(z0, zl, 2 * Math.PI * s.d, z0);
        const zAt = zinAbcd(losslessLine(z0, 2 * Math.PI * s.d), zl);
        const p2 = shuntArc(zAt, -s.b, z0);
        curves.push({ name: `solution ${i + 1}`, re: [...p1.re, ...p2.re], im: [...p1.im, ...p2.im], tone: i + 1 });
        const g1 = chainGamma([], { pos: s.d, len: s.l, kind }, zl, z0, 1);
        rows.push([i + 1, fx(s.d, 4), mm(s.d), fx(s.l, 4), mm(s.l), fx(abs(g1), 8), fx(100 * bw, 1)]);
      });
      r.steps.push(`ABCD check at f0 (line d, then the stub in shunt): |Γ| = ${fx(abs(chainGamma([], { pos: sols[0]!.d, len: sols[0]!.l, kind }, zl, z0, 1)), 9)} for solution 1. Swept over 0–2 f0, bandwidth with |Γ| ≤ ${gm} is ${fx(100 * bwFrac, 1)} % for the better solution.`);
      r.tables.push({ title: `Single ${kind} stub solutions`, columns: ['#', 'd (λ)', 'd (free space)', 'l (λ)', 'l (free space)', '|Γ| at f0', `BW |Γ|≤${gm} (%)`], rows });
      r.metrics.push(
        metric('Stub position d₁', sols[0]!.d, 'λ', mm(sols[0]!.d), 4),
        metric('Stub length l₁', sols[0]!.l, 'λ', mm(sols[0]!.l), 4),
        metric('Second solution', `${fx(sols[1]!.d, 3)} λ / ${fx(sols[1]!.l, 3)} λ`, '', 'd₂ / l₂'),
        metric('Bandwidth (better solution)', 100 * bwFrac, '%', `|Γ| ≤ ${gm}`, 1),
      );
      r.warnings.push('Shorter d and l give wider bandwidth; pick the solution with the shortest total length when you can.');
    } else {
      // Transformers need a real load: if Z_L is complex, first add a z0 line to the nearest real-impedance point.
      let dRot = 0;
      let rl = zl.re;
      if (Math.abs(zl.im) > 1e-9 * z0) {
        const phi = Math.atan2(gl.im, gl.re); // Γ(d) = Γ_L e^{−j4πd}; real where phase is 0 or π
        let d1 = phi / (4 * Math.PI);
        if (d1 < 0) d1 += 0.5;
        let d2 = (phi - Math.PI) / (4 * Math.PI);
        while (d2 < 0) d2 += 0.5;
        dRot = Math.min(d1, d2);
        const zr = zinAbcd(losslessLine(z0, 2 * Math.PI * dRot), zl);
        rl = zr.re;
        r.steps.push(`The load is complex, so a ${z0} Ω line of ${fx(dRot, 4)} λ (${mm(dRot)}) first turns it to a real ${fx(rl, 2)} Ω (a voltage ${rl > z0 ? 'maximum' : 'minimum'}). The transformer is designed for that resistance.`);
      }
      const N = method === 'qw' ? 1 : nSec;
      let zs: number[];
      let theory: (th: number) => number;
      if (method === 'qw' || (method === 'binomial' && N === 1)) {
        zs = [Math.sqrt(z0 * rl)];
        theory = (th) => Math.abs(rl - z0) / Math.sqrt((rl + z0) ** 2 + 4 * z0 * rl * Math.tan(th) ** 2);
        const arg = (gm / Math.sqrt(1 - gm * gm)) * ((2 * Math.sqrt(z0 * rl)) / Math.abs(rl - z0));
        theoryBw = arg >= 1 ? 2 : 2 - (4 / Math.PI) * Math.acos(arg);
        r.steps.push(`Quarter-wave section Z1 = √(Z0 R_L) = √(${z0} × ${fx(rl, 2)}) = ${fx(zs[0]!, 3)} Ω, length λ/4 (${mm(0.25)}). Exact |Γ(θ)| = |R_L − Z0|/√((R_L + Z0)² + 4 Z0 R_L tan²θ) (Pozar 5.64).`, `Bandwidth for |Γ| ≤ ${gm}: Δf/f0 = 2 − (4/π) cos⁻¹[Γm/√(1 − Γm²) · 2√(Z0 R_L)/|R_L − Z0|] = ${fx(100 * theoryBw, 1)} %.`);
      } else if (method === 'binomial') {
        zs = binomialZ(z0, rl, N);
        const A = 2 ** -N * ((rl - z0) / (rl + z0));
        theory = (th) => 2 ** N * Math.abs(A) * Math.abs(Math.cos(th)) ** N;
        const arg = 0.5 * (gm / Math.abs(A)) ** (1 / N);
        theoryBw = arg >= 1 ? 2 : 2 - (4 / Math.PI) * Math.acos(arg);
        r.steps.push(
          `Binomial, N = ${N}: A = 2^−N (R_L − Z0)/(R_L + Z0) = ${fx(A, 5)}; Γ(θ) = 2^N A cos^N θ is maximally flat at f0.`,
          `ln Z_{n+1} = ln Z_n + 2^−N C(N,n) ln(R_L/Z0): ${zs.map((z, i) => `Z${i + 1} = ${fx(z, 2)}`).join(', ')} Ω.`,
          `Bandwidth Δf/f0 = 2 − (4/π) cos⁻¹[½ (Γm/|A|)^{1/N}] = ${fx(100 * theoryBw, 1)} %.`,
        );
      } else {
        const ch = chebyshevDesign(z0, rl, N, gm);
        zs = ch.z;
        const A = gm;
        theory = (th) => A * Math.abs(chebT(N, ch.secm * Math.cos(th)));
        theoryBw = 2 - (4 * ch.thetaM) / Math.PI;
        r.steps.push(
          `Chebyshev, N = ${N}: sec θm = cosh[(1/N) cosh⁻¹(|ln(R_L/Z0)|/(2Γm))] = ${fx(ch.secm, 4)}, θm = ${fx((ch.thetaM * 180) / Math.PI, 2)}°.`,
          `Expanding Γm T_N(sec θm cos θ) into cos kθ gives the section reflections Γ_n = ${ch.refl.slice(0, Math.ceil((N + 1) / 2)).map((g) => fx(g, 4)).join(', ')} (symmetric).`,
          `ln Z_{n+1} = ln Z_n + 2Γ_n: ${zs.map((z, i) => `Z${i + 1} = ${fx(z, 2)}`).join(', ')} Ω. Bandwidth Δf/f0 = 2 − 4θm/π = ${fx(100 * theoryBw, 1)} %.`,
        );
      }
      const sections: [number, number][] = zs.map((z) => [z, Math.PI / 2]);
      if (dRot > 0) sections.push([z0, 2 * Math.PI * dRot]);
      const built = fn.map((f) => abs(chainGamma(sections, null, zl, z0, f)));
      bwFrac = measuredBw(fn, built, gm);
      series.push({ name: 'built (ABCD cascade)', x: fn, y: built, tone: 0 });
      series.push({ name: 'theory (small-reflection)', x: fn, y: fn.map((f) => theory((Math.PI / 2) * f)), style: 'dash', tone: 1 });
      r.steps.push(`Cascading the ABCD matrices of the ${zs.length} real λ/4 sections${dRot > 0 ? ' and the rotation line' : ''} gives |Γ| = ${fx(abs(chainGamma(sections, null, zl, z0, 1)), 6)} at f0 and a measured bandwidth of ${fx(100 * bwFrac, 1)} % for |Γ| ≤ ${gm}.`);
      // Smith path from the load through each section toward the source.
      let z = zl;
      const re: number[] = [];
      const im: number[] = [];
      for (const [zc, th] of sections.slice().reverse()) {
        const p = linePath(zc, z, th, z0);
        re.push(...p.re);
        im.push(...p.im);
        z = zinAbcd(losslessLine(zc, th), z);
      }
      curves.push({ name: 'through each section', re, im, tone: 1 });
      r.tables.push({
        title: 'Sections (from the source line toward the load)',
        columns: ['Section', 'Z (Ω)', 'Length (λ)', 'Length (free space)'],
        rows: [...zs.map((zz, i) => [i + 1, fx(zz, 3), '0.25', mm(0.25)] as (string | number)[]), ...(dRot > 0 ? [['rotation line', fx(z0, 1), fx(dRot, 4), mm(dRot)]] : [])],
      });
      r.metrics.push(
        metric('Sections', String(zs.length), '', zs.map((v) => fx(v, 1)).join(' / ') + ' Ω'),
        metric('Bandwidth (built)', 100 * bwFrac, '%', `|Γ| ≤ ${gm}`, 1),
        metric('Bandwidth (theory)', 100 * theoryBw, '%', 'small-reflection formula', 1),
        metric('Total length', zs.length * 0.25 + dRot, 'λ', mm(zs.length * 0.25 + dRot), 3),
      );
      if (zs.some((v) => v < 10 || v > 200)) r.warnings.push('A section impedance is outside about 10–200 Ω, which is hard to make in microstrip or coax.');
      if (dRot > 0) r.warnings.push('The theory curve covers the transformer alone; the rotation line adds extra frequency dependence to the built response.');
    }

    r.charts.push({
      kind: 'xy',
      title: '|Γ| vs normalised frequency',
      xLabel: 'f / f0',
      yLabel: '|Γ|',
      yMin: 0,
      yMax: Math.min(1, Math.max(0.3, abs(gl) * 1.1)),
      series,
      hlines: [{ y: gm, label: `Γm = ${gm}` }],
      markers: [{ x: 1, label: 'f0' }],
    });
    r.charts.push({ kind: 'smith', title: `Path from the load to the ${z0} Ω line`, z0, curves, points: [{ name: 'load', re: gl.re, im: gl.im, tone: 0 }, { name: 'matched', re: 0, im: 0, tone: 5 }] });

    r.outputs = { freqMHz: fMHz, bwFrac };
    r.data = { method, load: zl, z0, bandwidthFraction: bwFrac, theoryBandwidthFraction: Number.isFinite(theoryBw) ? theoryBw : null, response: { fn, curves: series } };
    return r;
  },
  method: [
    'All matching here uses lossless line sections, described by ABCD matrices [[cos θ, jZc sin θ],[j sin θ/Zc, cos θ]] and shunt stubs [[1, 0],[jB, 1]]. The response is computed by multiplying the real sections together at each frequency, so it includes everything the simple design formulas leave out.',
    'Single shunt stub (Pozar §5.2): move along the line a distance d until the admittance is Y0 + jB, then cancel jB with a stub. With t = tan βd, t = [X_L ± √(R_L((Z0 − R_L)² + X_L²)/Z0)]/(R_L − Z0); an open stub needs l = −(1/2π) tan⁻¹(B/Y0) and a shorted one l = (1/2π) tan⁻¹(Y0/B).',
    'Quarter-wave and multisection transformers need a real load, so a complex load is first rotated along a Z0 line to the nearest voltage maximum or minimum. A binomial transformer makes Γ(θ) = A(1 + e^{−2jθ})^N (maximally flat); the sections follow ln Z_{n+1} = ln Z_n + 2^−N C(N,n) ln(Z_L/Z0). A Chebyshev transformer makes Γ(θ) = Γm e^{−jNθ} T_N(sec θm cos θ), equal ripple Γm across the band, with sec θm = cosh[(1/N) cosh⁻¹(|ln(Z_L/Z0)|/(2Γm))]; the cosine-series coefficients of T_N give the section reflections.',
    'The theory curves use the small-reflection approximation; the built curve is exact for ideal lines, so the two differ slightly when the impedance ratio is large.',
  ],
  limits: [
    'Ideal TEM lines: no loss, no dispersion, no junction or open-end effects. Real microstrip stubs need open-end and T-junction corrections.',
    'Lengths are electrical (in wavelengths) and in free space; multiply by the velocity factor (1/√ε_eff for microstrip) for the physical length.',
    'Chebyshev and binomial impedances use the logarithmic small-reflection design; exact synthesis tables (Matthaei, Young & Jones) differ by a fraction of a percent.',
  ],
  references: [
    'D. M. Pozar, Microwave Engineering, 4th ed., Wiley 2012, §5.2 (single-stub tuning, Example 5.2), §5.4–5.7 (quarter-wave, binomial Example 5.6, Chebyshev Example 5.7).',
    'R. E. Collin, Foundations for Microwave Engineering, 2nd ed., IEEE Press 2001, ch. 5 (theory of small reflections, Chebyshev transformers).',
    'G. L. Matthaei, L. Young, E. M. T. Jones, Microwave Filters, Impedance-Matching Networks, and Coupling Structures, Artech House 1980, ch. 6.',
  ],
};
