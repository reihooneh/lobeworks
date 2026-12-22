// Root finding and optimisation shared by the tools.
import { Rng } from './rng.js';

/** Brent's method for a root of f in [a, b] (f(a), f(b) must differ in sign). */
export function brent(f: (x: number) => number, a: number, b: number, tol = 1e-12, maxIter = 200): number {
  let fa = f(a);
  let fb = f(b);
  if (fa === 0) return a;
  if (fb === 0) return b;
  if (fa * fb > 0) throw new RangeError('brent: root not bracketed');
  let cc = a;
  let fc = fa;
  let d = b - a;
  let e = d;
  for (let i = 0; i < maxIter; i++) {
    if (fb * fc > 0) {
      cc = a;
      fc = fa;
      d = b - a;
      e = d;
    }
    if (Math.abs(fc) < Math.abs(fb)) {
      a = b;
      b = cc;
      cc = a;
      fa = fb;
      fb = fc;
      fc = fa;
    }
    const tol1 = 2 * Number.EPSILON * Math.abs(b) + 0.5 * tol;
    const xm = 0.5 * (cc - b);
    if (Math.abs(xm) <= tol1 || fb === 0) return b;
    if (Math.abs(e) >= tol1 && Math.abs(fa) > Math.abs(fb)) {
      const s = fb / fa;
      let p: number;
      let q: number;
      if (a === cc) {
        p = 2 * xm * s;
        q = 1 - s;
      } else {
        const qq = fa / fc;
        const r = fb / fc;
        p = s * (2 * xm * qq * (qq - r) - (b - a) * (r - 1));
        q = (qq - 1) * (r - 1) * (s - 1);
      }
      if (p > 0) q = -q;
      p = Math.abs(p);
      if (2 * p < Math.min(3 * xm * q - Math.abs(tol1 * q), Math.abs(e * q))) {
        e = d;
        d = p / q;
      } else {
        d = xm;
        e = d;
      }
    } else {
      d = xm;
      e = d;
    }
    a = b;
    fa = fb;
    b += Math.abs(d) > tol1 ? d : xm > 0 ? tol1 : -tol1;
    fb = f(b);
  }
  return b;
}

/** Golden-section search for the minimum of a unimodal f on [a, b]. */
export function goldenMin(f: (x: number) => number, a: number, b: number, tol = 1e-9): { x: number; f: number } {
  const g = (Math.sqrt(5) - 1) / 2;
  let x1 = b - g * (b - a);
  let x2 = a + g * (b - a);
  let f1 = f(x1);
  let f2 = f(x2);
  for (let i = 0; i < 300 && b - a > tol; i++) {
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
  const x = 0.5 * (a + b);
  return { x, f: f(x) };
}

export interface DEOptions {
  lower: number[];
  upper: number[];
  population?: number;
  generations?: number;
  F?: number;
  CR?: number;
  seed?: number;
  /** Stop when wall-clock time (ms) exceeds this. */
  budgetMs?: number;
  /** Optional starting point placed in the initial population. */
  start?: number[];
  onGeneration?: (gen: number, best: number) => void;
}

export interface DEResult {
  x: number[];
  f: number;
  evaluations: number;
  generations: number;
  history: number[];
}

/** Differential evolution (DE/rand-to-best/1/bin) minimising f within box bounds. */
export function differentialEvolution(f: (x: number[]) => number, o: DEOptions): DEResult {
  const dim = o.lower.length;
  const np = o.population ?? Math.max(12, 8 * dim);
  const gens = o.generations ?? 60;
  const F = o.F ?? 0.6;
  const CR = o.CR ?? 0.85;
  const rng = new Rng(o.seed ?? 1);
  const t0 = Date.now();
  const pop: number[][] = [];
  const fit: number[] = [];
  let evals = 0;
  const evalf = (x: number[]) => {
    evals++;
    const v = f(x);
    return Number.isFinite(v) ? v : Infinity;
  };
  for (let i = 0; i < np; i++) {
    const x = i === 0 && o.start ? o.start.slice() : o.lower.map((lo, d) => lo + rng.next() * (o.upper[d]! - lo));
    pop.push(x);
    fit.push(evalf(x));
  }
  let bestI = fit.indexOf(Math.min(...fit));
  const history = [fit[bestI]!];
  let g = 0;
  for (g = 0; g < gens; g++) {
    if (o.budgetMs !== undefined && Date.now() - t0 > o.budgetMs) break;
    for (let i = 0; i < np; i++) {
      let r1 = i;
      let r2 = i;
      while (r1 === i) r1 = Math.floor(rng.next() * np);
      while (r2 === i || r2 === r1) r2 = Math.floor(rng.next() * np);
      const jr = Math.floor(rng.next() * dim);
      const trial = pop[i]!.slice();
      for (let d = 0; d < dim; d++) {
        if (d === jr || rng.next() < CR) {
          let v = pop[i]![d]! + F * (pop[bestI]![d]! - pop[i]![d]!) + F * (pop[r1]![d]! - pop[r2]![d]!);
          // Reflect back inside the box.
          if (v < o.lower[d]!) v = o.lower[d]! + rng.next() * (pop[i]![d]! - o.lower[d]!);
          if (v > o.upper[d]!) v = o.upper[d]! - rng.next() * (o.upper[d]! - pop[i]![d]!);
          trial[d] = v;
        }
      }
      const ft = evalf(trial);
      if (ft <= fit[i]!) {
        pop[i] = trial;
        fit[i] = ft;
        if (ft < fit[bestI]!) bestI = i;
      }
    }
    history.push(fit[bestI]!);
    o.onGeneration?.(g, fit[bestI]!);
  }
  return { x: pop[bestI]!.slice(), f: fit[bestI]!, evaluations: evals, generations: g, history };
}

/** Nelder–Mead simplex minimisation (unconstrained; clamp inside f if needed). */
export function nelderMead(f: (x: number[]) => number, start: number[], step: number[], maxIter = 400, tol = 1e-10): { x: number[]; f: number } {
  const n = start.length;
  const pts: number[][] = [start.slice()];
  for (let i = 0; i < n; i++) {
    const p = start.slice();
    p[i] = p[i]! + step[i]!;
    pts.push(p);
  }
  let vals = pts.map(f);
  for (let it = 0; it < maxIter; it++) {
    const order = vals.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0]).map((p) => p[1]);
    const sp = order.map((i) => pts[i]!);
    const sv = order.map((i) => vals[i]!);
    pts.splice(0, pts.length, ...sp);
    vals = sv;
    if (Math.abs(vals[n]! - vals[0]!) < tol) break;
    const cen = new Array<number>(n).fill(0);
    for (let i = 0; i < n; i++) for (let d = 0; d < n; d++) cen[d] = cen[d]! + pts[i]![d]! / n;
    const worst = pts[n]!;
    const refl = cen.map((cv, d) => cv + (cv - worst[d]!));
    const fr = f(refl);
    if (fr < vals[0]!) {
      const exp = cen.map((cv, d) => cv + 2 * (cv - worst[d]!));
      const fe = f(exp);
      if (fe < fr) {
        pts[n] = exp;
        vals[n] = fe;
      } else {
        pts[n] = refl;
        vals[n] = fr;
      }
    } else if (fr < vals[n - 1]!) {
      pts[n] = refl;
      vals[n] = fr;
    } else {
      const con = cen.map((cv, d) => cv + 0.5 * (worst[d]! - cv));
      const fc = f(con);
      if (fc < vals[n]!) {
        pts[n] = con;
        vals[n] = fc;
      } else {
        for (let i = 1; i <= n; i++) {
          pts[i] = pts[i]!.map((v, d) => pts[0]![d]! + 0.5 * (v - pts[0]![d]!));
          vals[i] = f(pts[i]!);
        }
      }
    }
  }
  let bi = 0;
  for (let i = 1; i <= n; i++) if (vals[i]! < vals[bi]!) bi = i;
  return { x: pts[bi]!, f: vals[bi]! };
}
