// Tool: lumped matching network designer (L, Pi, T).
import { c, gamma, inv, abs, type Complex } from '../core/complex.js';
import { cascade, seriesZ, shuntY, zinAbcd, seriesArc, shuntArc, returnLossDb, zfmt, type Abcd } from '../core/linekit.js';
import { brent } from '../core/optimise.js';
import { num, str } from '../core/validate.js';
import { fx, linspace, metric, nearestE, si } from './common.js';
import { emptyResult, type ToolDef } from './types.js';

/** One element: a series reactance x (Ω) or a shunt susceptance b (S) at f0. Listed source → load. */
export interface Element {
  place: 'series' | 'shunt';
  /** Reactance (series) or susceptance (shunt) at f0. */
  value: number;
}

export interface Part {
  place: 'series' | 'shunt';
  kind: 'L' | 'C';
  /** Henry or farad. */
  value: number;
}

export interface LSolution {
  /** 'shunt-load': shunt across the load, series toward the source. 'series-load': series at the load, shunt at the source. */
  topology: 'shunt-load' | 'series-load';
  x: number; // series reactance
  b: number; // shunt susceptance
}

/**
 * All exact L-section solutions transforming zl into a real resistance r0 (Pozar §5.1),
 * written in admittance/impedance form so no branch divides by a vanishing B.
 */
export function lSolutions(zl: Complex, r0: number): LSolution[] {
  const out: LSolution[] = [];
  // Shunt element next to the load: needs G ≤ 1/r0.
  const y = inv(zl);
  const g = y.re;
  const disc = g / r0 - g * g;
  if (disc >= -1e-15) {
    const root = Math.sqrt(Math.max(0, disc));
    for (const s of root === 0 ? [1] : [1, -1]) {
      const bt = s * root;
      const b = bt - y.im;
      const x = bt / (g * g + bt * bt); // series X cancels Im(1/(G + jBt)) = −Bt/(G²+Bt²)
      out.push({ topology: 'shunt-load', x, b });
    }
  }
  // Series element next to the load: needs R ≤ r0.
  const disc2 = zl.re * r0 - zl.re * zl.re;
  if (disc2 >= -1e-12) {
    const root = Math.sqrt(Math.max(0, disc2));
    for (const s of root === 0 ? [1] : [1, -1]) {
      const xt = s * root;
      const x = xt - zl.im;
      const b = xt / (zl.re * zl.re + xt * xt); // shunt B cancels Im(1/(R + jXt))
      out.push({ topology: 'series-load', x, b });
    }
  }
  return out;
}

/** Convert an L solution into an element list (source → load). */
export function lElements(s: LSolution): Element[] {
  return s.topology === 'shunt-load'
    ? [{ place: 'series', value: s.x }, { place: 'shunt', value: s.b }]
    : [{ place: 'shunt', value: s.b }, { place: 'series', value: s.x }];
}

const TINY = 1e-12;

/** Pi network: shunt at the load + L down to Rv, then L up from Rv to z0; the two series reactances merge. */
export function piSolutions(zl: Complex, z0: number, q: number): Element[][] {
  const rh = Math.max(z0, zl.re);
  const rv = rh / (q * q + 1);
  const qmin = Math.sqrt(rh / Math.min(z0, zl.re) - 1);
  if (!(rv < Math.min(z0, zl.re))) throw new Error(`Loaded Q ${fx(q, 1)} is too low for a Pi network here; it needs Q > ${fx(qmin, 2)}.`);
  const out: Element[][] = [];
  const loadSide = lSolutions(zl, rv).filter((s) => s.topology === 'shunt-load');
  const srcSide = lSolutions(c(rv), z0).filter((s) => s.topology === 'series-load');
  for (const a of loadSide)
    for (const b of srcSide)
      out.push([
        { place: 'shunt', value: b.b },
        { place: 'series', value: a.x + b.x },
        { place: 'shunt', value: a.b },
      ]);
  return out;
}

/** T network: series at the load + L up to Rv, then L down from Rv to z0; the two shunts merge. */
export function tSolutions(zl: Complex, z0: number, q: number): Element[][] {
  const rl = Math.min(z0, zl.re);
  const rv = rl * (q * q + 1);
  const qmin = Math.sqrt(Math.max(z0, zl.re) / rl - 1);
  if (!(rv > Math.max(z0, zl.re))) throw new Error(`Loaded Q ${fx(q, 1)} is too low for a T network here; it needs Q > ${fx(qmin, 2)}.`);
  const out: Element[][] = [];
  const loadSide = lSolutions(zl, rv).filter((s) => s.topology === 'series-load');
  const srcSide = lSolutions(c(rv), z0).filter((s) => s.topology === 'shunt-load');
  for (const a of loadSide)
    for (const b of srcSide)
      out.push([
        { place: 'series', value: b.x },
        { place: 'shunt', value: a.b + b.b },
        { place: 'series', value: a.x },
      ]);
  return out;
}

/** Turn reactances/susceptances at f0 into L and C (dropping elements that are zero). */
export function toParts(els: Element[], f0: number): Part[] {
  const w = 2 * Math.PI * f0;
  const parts: Part[] = [];
  for (const e of els) {
    if (Math.abs(e.value) < TINY) continue;
    if (e.place === 'series') parts.push(e.value > 0 ? { place: 'series', kind: 'L', value: e.value / w } : { place: 'series', kind: 'C', value: -1 / (w * e.value) });
    else parts.push(e.value > 0 ? { place: 'shunt', kind: 'C', value: e.value / w } : { place: 'shunt', kind: 'L', value: -1 / (w * e.value) });
  }
  return parts;
}

export const roundParts = (parts: Part[]): Part[] => parts.map((p) => ({ ...p, value: nearestE(p.value, 'E24') }));

function partAbcd(p: Part, f: number): Abcd {
  const w = 2 * Math.PI * f;
  if (p.place === 'series') return seriesZ(c(0, p.kind === 'L' ? w * p.value : -1 / (w * p.value)));
  return shuntY(c(0, p.kind === 'C' ? w * p.value : -1 / (w * p.value)));
}

/** Load model: R in series with the L or C that gives X at f0 (so the load reactance scales with frequency). */
export function loadAt(zl: Complex, f0: number, f: number): Complex {
  if (Math.abs(zl.im) < TINY) return c(zl.re);
  return c(zl.re, zl.im > 0 ? (zl.im * f) / f0 : (zl.im * f0) / f);
}

/** Input impedance of the realised network (source → load list of parts) at frequency f. */
export function networkZin(parts: Part[], zl: Complex, f0: number, f: number): Complex {
  return zinAbcd(cascade(parts.map((p) => partAbcd(p, f))), loadAt(zl, f0, f));
}

/** −10 dB return-loss bandwidth around f0 (Hz), edges refined by Brent. Returns 0 if f0 itself is worse than 10 dB. */
export function bandwidth10(parts: Part[], zl: Complex, z0: number, f0: number): { lo: number; hi: number; bw: number } {
  const rl = (f: number) => returnLossDb(gamma(networkZin(parts, zl, f0, f), z0)) - 10;
  if (rl(f0) < 0) return { lo: f0, hi: f0, bw: 0 };
  const edge = (dir: 1 | -1): number => {
    // March outward geometrically, then bracket.
    let prev = f0;
    for (let k = 1; k <= 400; k++) {
      const step = f0 * 0.002 * 1.03 ** k;
      const f = dir > 0 ? Math.min(f0 * 20, prev + step) : Math.max(f0 / 20, prev - step);
      if (rl(f) < 0) return brent(rl, Math.min(prev, f), Math.max(prev, f), f0 * 1e-9);
      if (f === f0 * 20 || f === f0 / 20) return f;
      prev = f;
    }
    return prev;
  };
  const lo = edge(-1);
  const hi = edge(1);
  return { lo, hi, bw: hi - lo };
}

const partLabel = (p: Part): string => `${p.place} ${p.kind} ${si(p.value, p.kind === 'L' ? 'H' : 'F')}`;

export const lmatchTool: ToolDef = {
  id: 'lmatch',
  title: 'Matching network designer',
  category: 'lines',
  problem: "Make an antenna's impedance look like 50 Ω to the radio.",
  technique: 'Exact L-section solutions, Pi/T by virtual resistance, E24 rounding, ABCD sweep of the real network',
  keywords: ['matching', 'l network', 'pi network', 't network', 'tuner', 'smith chart', 'impedance match', 'return loss', 'bandwidth', 'lc'],
  fields: [
    { kind: 'number', key: 'freq', label: 'Frequency', unit: 'MHz', min: 0.1, max: 6000, step: 0.01, default: 145 },
    { kind: 'number', key: 'zr', label: 'Load resistance', unit: 'Ω', min: 0.5, max: 5000, step: 0.1, default: 25 },
    { kind: 'number', key: 'zx', label: 'Load reactance', unit: 'Ω', min: -5000, max: 5000, step: 0.1, default: 15 },
    { kind: 'number', key: 'z0', label: 'Source impedance', unit: 'Ω', min: 1, max: 600, step: 0.1, default: 50 },
    {
      kind: 'select',
      key: 'network',
      label: 'Network',
      options: [
        { value: 'l', label: 'L (two parts)' },
        { value: 'pi', label: 'Pi (three parts, set Q)' },
        { value: 't', label: 'T (three parts, set Q)' },
      ],
      default: 'l',
    },
    { kind: 'number', key: 'q', label: 'Loaded Q (Pi/T)', min: 1, max: 50, step: 0.1, default: 5, help: 'Higher Q gives narrower bandwidth and more harmonic rejection. Ignored for L.' },
  ],
  presets: [
    { name: 'Pozar Example 5.1 (200 − j100 Ω to 100 Ω, 500 MHz)', values: { freq: 500, zr: 200, zx: -100, z0: 100, network: 'l', q: 5 } },
    { name: 'Short 2 m whip (25 + j15 Ω)', values: { freq: 145, zr: 25, zx: 15, z0: 50, network: 'l', q: 5 } },
    { name: 'End-fed wire on 40 m, Pi tank (Q 10)', values: { freq: 7.1, zr: 2200, zx: -300, z0: 50, network: 'pi', q: 10 } },
    { name: 'Short HF vertical on 80 m, T network (Q 4)', values: { freq: 3.6, zr: 12, zx: -450, z0: 50, network: 't', q: 4 } },
    { name: '433 MHz chip antenna (8 − j30 Ω)', values: { freq: 433.92, zr: 8, zx: -30, z0: 50, network: 'l', q: 5 } },
  ],
  run(inp) {
    const r = emptyResult();
    const fMHz = num(inp, 'freq');
    const f0 = fMHz * 1e6;
    const zl = c(num(inp, 'zr'), num(inp, 'zx'));
    const z0 = num(inp, 'z0');
    const net = str(inp, 'network');
    const q = num(inp, 'q');
    const w = 2 * Math.PI * f0;

    let sets: Element[][];
    let rv = NaN;
    if (net === 'l') sets = lSolutions(zl, z0).map(lElements);
    else if (net === 'pi') {
      sets = piSolutions(zl, z0, q);
      rv = Math.max(z0, zl.re) / (q * q + 1);
    } else {
      sets = tSolutions(zl, z0, q);
      rv = Math.min(z0, zl.re) * (q * q + 1);
    }
    if (!sets.length) throw new Error('No matching network of this type exists for this load.');

    const sols = sets.map((els, i) => {
      const exact = toParts(els, f0);
      const e24 = roundParts(exact);
      const zExact = networkZin(exact, zl, f0, f0);
      const zE24 = networkZin(e24, zl, f0, f0);
      const bw = bandwidth10(e24, zl, z0, f0);
      return { i: i + 1, els, exact, e24, zExact, zE24, rl: returnLossDb(gamma(zE24, z0)), bw };
    });
    const ranked = sols.slice().sort((a, b) => b.bw.bw - a.bw.bw || b.rl - a.rl);
    const best = ranked[0]!;
    const gl = gamma(zl, z0);

    r.metrics.push(
      metric('Solutions found', String(sols.length), '', net === 'l' ? 'all exact L sections' : `virtual resistance ${fx(rv, 2)} Ω`),
      metric('Widest −10 dB bandwidth', best.bw.bw / 1e6, 'MHz', `solution ${best.i}: ${best.e24.map((p) => `${p.kind}`).join('–') || 'no parts'} with E24 values`, 3),
      metric('Return loss at f0 (E24 parts)', best.rl, 'dB', '', 1),
      metric('Load mismatch before matching', abs(gl), '|Γ|', `SWR ${fx((1 + abs(gl)) / (1 - abs(gl)), 2)}`, 3),
    );

    const ys = inv(zl);
    r.steps.push(
      `Load Z_L = ${zfmt(zl)} Ω (Y_L = ${fx(ys.re * 1000, 4)} ${ys.im < 0 ? '−' : '+'} j${fx(Math.abs(ys.im) * 1000, 4)} mS), source ${z0} Ω, ω = 2π × ${fx(fMHz, 3)} MHz = ${fx(w, 0)} rad/s.`,
      `Shunt element next to the load is possible when G_L ≤ 1/Z0 (${fx(ys.re * 1000, 4)} ≤ ${fx(1000 / z0, 4)} mS: ${ys.re <= 1 / z0 + 1e-15 ? 'yes' : 'no'}); series element next to the load when R_L ≤ Z0 (${fx(zl.re, 2)} ≤ ${z0}: ${zl.re <= z0 ? 'yes' : 'no'}).`,
      net === 'l'
        ? `Shunt-first: total B_t = ±√(G/Z0 − G²), shunt B = B_t − B_L, series X = B_t/(G² + B_t²). Series-first: X_t = ±√(R Z0 − R²), series X = X_t − X_L, shunt B = X_t/(R² + X_t²). ${sols.map((s) => `#${s.i}: ${s.els.map((e) => (e.place === 'series' ? `X = ${fx(e.value, 2)} Ω` : `B = ${fx(e.value * 1000, 4)} mS`)).join(', ')}`).join('; ')}.`
        : net === 'pi'
          ? `Pi: virtual resistance R_v = R_high/(Q² + 1) = ${fx(Math.max(z0, zl.re), 1)}/(${fx(q, 1)}² + 1) = ${fx(rv, 3)} Ω, below both ends. A shunt-first L brings the load down to R_v and a series-first L brings R_v up to ${z0} Ω; their two series reactances add.`
          : `T: virtual resistance R_v = R_low (Q² + 1) = ${fx(Math.min(z0, zl.re), 2)} × (${fx(q, 1)}² + 1) = ${fx(rv, 2)} Ω, above both ends. A series-first L takes the load up to R_v and a shunt-first L takes R_v down to ${z0} Ω; their two shunt susceptances add.`,
      `Parts: X > 0 is L = X/ω, X < 0 is C = −1/(ωX); B > 0 is C = B/ω, B < 0 is L = −1/(ωB). Best solution #${best.i}: ${best.exact.map(partLabel).join(', ') || 'nothing needed'} (source → load).`,
      `Checked with the ABCD cascade at f0: exact parts give Z_in = ${zfmt(best.zExact, 6)} Ω; nearest E24 parts (${best.e24.map((p) => si(p.value, p.kind === 'L' ? 'H' : 'F')).join(', ')}) give ${zfmt(best.zE24, 2)} Ω, return loss ${fx(best.rl, 1)} dB.`,
      `Swept the E24 network with the load modelled as R plus a fixed ${zl.im >= 0 ? 'inductor' : 'capacitor'}; the −10 dB edges found by Brent's method are ${fx(best.bw.lo / 1e6, 3)} and ${fx(best.bw.hi / 1e6, 3)} MHz (${fx((100 * best.bw.bw) / f0, 1)} %).`,
    );

    // Smith chart paths (exact values), load → source.
    const curves: { name: string; re: number[]; im: number[]; tone?: number }[] = [];
    const points: { name: string; re: number; im: number; tone?: number }[] = [{ name: 'load', re: gl.re, im: gl.im, tone: 0 }];
    for (const s of sols) {
      let z = zl;
      const re: number[] = [];
      const im: number[] = [];
      for (const e of s.els.slice().reverse()) {
        const arc = e.place === 'series' ? seriesArc(z, e.value, z0) : shuntArc(z, e.value, z0);
        re.push(...arc.re);
        im.push(...arc.im);
        z = e.place === 'series' ? c(z.re, z.im + e.value) : inv(c(inv(z).re, inv(z).im + e.value));
      }
      curves.push({ name: `solution ${s.i}`, re, im, tone: s.i });
    }
    points.push({ name: 'matched (centre)', re: 0, im: 0, tone: 5 });
    r.charts.push({ kind: 'smith', title: `Element-by-element path to ${z0} Ω`, z0, curves, points });

    // Return loss sweep of each E24 network.
    const span = Math.min(0.6, Math.max(0.05, (3 * best.bw.bw) / f0 || 0.2));
    const fs = linspace(f0 * (1 - span), f0 * (1 + span), 301);
    r.charts.push({
      kind: 'xy',
      title: 'Return loss of the built networks (E24 parts)',
      xLabel: 'Frequency (MHz)',
      yLabel: 'Return loss (dB)',
      yMin: 0,
      yMax: 40,
      series: sols.map((s) => ({ name: `#${s.i} ${s.e24.map((p) => p.kind).join('–')}`, x: fs.map((f) => f / 1e6), y: fs.map((f) => Math.min(40, returnLossDb(gamma(networkZin(s.e24, zl, f0, f), z0)))), tone: s.i })),
      hlines: [{ y: 10, label: '10 dB' }],
      markers: [{ x: fMHz, label: 'f0' }],
    });

    r.tables.push({
      title: 'All solutions, ranked by −10 dB bandwidth (parts listed source → load)',
      columns: ['Rank', '#', 'Exact parts', 'E24 parts', 'RL at f0 (dB)', '−10 dB BW (MHz)', 'BW (%)'],
      rows: ranked.map((s, k) => [k + 1, s.i, s.exact.map(partLabel).join(', ') || '—', s.e24.map(partLabel).join(', ') || '—', fx(s.rl, 1), fx(s.bw.bw / 1e6, 3), fx((100 * s.bw.bw) / f0, 1)]),
    });

    for (const s of sols) {
      if (s.bw.bw === 0) r.warnings.push(`Solution ${s.i}: E24 rounding detunes it below 10 dB return loss at f0; use a trimmer or a closer value.`);
      for (const p of s.exact) {
        if (p.kind === 'C' && p.value < 0.5e-12) r.warnings.push(`Solution ${s.i} needs ${si(p.value, 'F')}: smaller than typical stray capacitance.`);
        if (p.kind === 'L' && p.value < 1e-9) r.warnings.push(`Solution ${s.i} needs ${si(p.value, 'H')}: a few millimetres of track, hard to build as a part.`);
      }
    }
    if (best.bw.hi >= f0 * 19.9 || best.bw.lo <= f0 / 19.9) r.warnings.push('The match stays below −10 dB over a very wide span; the bandwidth is capped at f0/20 to 20·f0.');

    r.outputs = { freqMHz: fMHz, bwMHz: best.bw.bw / 1e6, rlDb: best.rl };
    r.data = {
      load: zl,
      z0,
      network: net,
      virtualResistance: Number.isFinite(rv) ? rv : null,
      solutions: sols.map((s) => ({ id: s.i, elements: s.els, exact: s.exact, e24: s.e24, zinExact: s.zExact, zinE24: s.zE24, rlDb: s.rl, bandwidthHz: s.bw })),
    };
    return r;
  },
  method: [
    'An L network is one series and one shunt reactance. If the shunt part sits across the load, it must bring the load admittance onto the circle Re(1/Y) = Z0: with Y_L = G + jB_L the total susceptance is B_t = ±√(G/Z0 − G²), which needs G ≤ 1/Z0; the series part X = B_t/(G² + B_t²) then cancels the leftover reactance. If the series part sits at the load, X_t = ±√(R Z0 − R²) (needs R ≤ Z0) and the shunt part B = X_t/(R² + X_t²) cancels what is left. These are Pozar\'s §5.1 formulas rearranged so no branch divides by zero; every solution is found, both topologies and both signs.',
    'Pi and T networks add a third part so you can choose the loaded Q. A Pi network is two L sections back to back through a virtual resistance R_v = R_high/(Q² + 1) lower than both ends; a T network uses R_v = R_low(Q² + 1) higher than both. Their adjacent series (Pi) or shunt (T) parts merge into one.',
    'Each reactance becomes an inductor or capacitor at f0 and is rounded to the nearest E24 value. The network you would actually build is then swept: each part is a series [[1, Z],[0, 1]] or shunt [[1, 0],[Y, 1]] ABCD matrix, the chain is multiplied out, and Z_in = (A Z_L + B)/(C Z_L + D). The load is modelled as its resistance in series with the inductor or capacitor that gives its reactance at f0. The −10 dB return-loss edges are located by Brent\'s method, and solutions are ranked by that bandwidth.',
  ],
  limits: [
    'Parts are ideal: no inductor Q, self-resonance or pad parasitics. Above a few hundred MHz, small parts and track lengths matter as much as the values.',
    'A real antenna\'s impedance changes faster with frequency than the simple R + L/C load model, so the bandwidth shown is usually optimistic for resonant antennas.',
    'The source impedance is real.',
  ],
  references: [
    'D. M. Pozar, Microwave Engineering, 4th ed., Wiley 2012, §5.1 "Matching with lumped elements (L networks)", Example 5.1.',
    'C. Bowick, RF Circuit Design, 2nd ed., Newnes 2008, ch. 4 (Pi and T networks by virtual resistance and loaded Q).',
    'IEC 60063:2015, Preferred number series for resistors and capacitors (E24).',
  ],
  chains: [
    {
      to: 'link',
      label: 'Carry on to a link budget at this frequency',
      map: (o) => ({ freq: Number(Math.min(100000, Math.max(1, o.freqMHz!)).toFixed(3)) }),
    },
  ],
};
