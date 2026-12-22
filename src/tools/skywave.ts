// Tool: HF skywave ray tracer (spherically stratified ionosphere, RK4).
import { num, str } from '../core/validate.js';
import { goldenMin } from '../core/optimise.js';
import { fx, linspace, metric } from './common.js';
import { emptyResult, type ToolDef, type Series } from './types.js';

export const RE = 6371; // Earth radius, km

export interface Iono {
  foF2: number; // MHz
  hm: number; // km
  ym: number; // semi-thickness, km (Chapman scale height H = ym/2)
  layer: 'chapman' | 'qp';
}

export interface Profile {
  /** Plasma frequency squared f_N² (MHz²) at radius r (km); zero outside the layer. */
  fn2: (r: number) => number;
  /** The layer formula and its radial derivative continued smoothly through the base
   *  (used inside the integrator so a step that touches the base sees no kink). */
  fn2In: (r: number) => number;
  dfn2: (r: number) => number;
  rb: number; // radius of the layer base (below it f_N = 0)
  rm: number; // radius of the peak
}

/** Lowest height of a Chapman layer (the profile is cut to zero below it). */
export const chapmanBase = (io: Iono): number => Math.max(io.hm - 2 * io.ym, 60);

export function makeProfile(io: Iono): Profile {
  const F = io.foF2 * io.foF2;
  const rm = RE + io.hm;
  if (io.layer === 'qp') {
    const rb = rm - io.ym;
    const k = rb / io.ym;
    return {
      rb,
      rm,
      fn2: (r) => {
        if (r <= rb) return 0;
        const g = ((r - rm) * k) / r;
        const v = 1 - g * g;
        return v > 0 ? F * v : 0;
      },
      fn2In: (r) => {
        const g = ((r - rm) * k) / r;
        return r > rm && g >= 1 ? 0 : F * (1 - g * g);
      },
      dfn2: (r) => {
        const g = ((r - rm) * k) / r;
        if (r > rm && g >= 1) return 0;
        return -2 * F * g * ((k * rm) / (r * r));
      },
    };
  }
  const H = io.ym / 2;
  const rb = RE + chapmanBase(io);
  const shape = (r: number): number => {
    const z = (r - rm) / H;
    return Math.exp(0.5 * (1 - z - Math.exp(-z)));
  };
  return {
    rb,
    rm,
    fn2: (r) => (r < rb ? 0 : F * shape(r)),
    fn2In: (r) => F * shape(r),
    dfn2: (r) => {
      const z = (r - rm) / H;
      return (F * shape(r) * 0.5 * (Math.exp(-z) - 1)) / H;
    },
  };
}

export interface Ray {
  elevDeg: number;
  fate: 'ground' | 'escape' | 'trapped';
  rangeKm: number; // ground range (Infinity unless fate = ground)
  apexKm: number; // highest point above ground
  groupKm: number; // group (virtual) path
  bouguerErr: number; // max |r n cos β − K| / K along the in-layer path
  x?: number[];
  y?: number[];
}

/**
 * Trace one ray. Below the layer the path is a straight line (done exactly);
 * inside the layer RK4 integrates, with group path τ as the parameter,
 *   dr/dτ = p_r, dθ/dτ = p_t/r, dp_r/dτ = p_t²/r + ½ d(n²)/dr, dp_t/dτ = −p_r p_t / r,
 * where (p_r, p_t) = n·(sin β, cos β). Bouguer's invariant r·p_t is not imposed, only checked.
 */
export function traceRay(io: Iono, fMHz: number, elevDeg: number, record = false, prof: Profile = makeProfile(io)): Ray {
  const { dfn2, rb, rm } = prof;
  const f2 = fMHz * fMHz;
  const b0 = (elevDeg * Math.PI) / 180;
  const K = RE * Math.cos(b0);
  const xs: number[] = [];
  const ys: number[] = [];
  const push = (r: number, th: number): void => {
    xs.push(RE * th);
    ys.push(r - RE);
  };
  // Leg 1: straight line from the ground to the layer base.
  const gam = Math.acos(Math.min(1, K / rb));
  const th1 = gam - b0;
  const s1 = Math.sqrt(Math.max(0, rb * rb - K * K)) - RE * Math.sin(b0);
  if (record) {
    for (const s of linspace(0, s1, 16)) {
      const r = Math.sqrt(RE * RE + s * s + 2 * RE * s * Math.sin(b0));
      push(r, Math.atan2(s * Math.cos(b0), RE + s * Math.sin(b0)));
    }
  }
  // In-layer integration.
  let r = rb;
  let th = th1;
  let pt = K / rb;
  const n2b = 1 - prof.fn2In(rb) / f2;
  let pr = Math.sqrt(Math.max(0, n2b - pt * pt));
  const h = Math.min(4, Math.max(0.25, io.ym / 40));
  let tau = 0;
  let apex = rb;
  let berr = 0;
  const kRef = Math.max(K, 1e-9);
  const der = (r_: number, pr_: number, pt_: number, o: Float64Array): void => {
    o[0] = pr_;
    o[1] = pt_ / r_;
    o[2] = (pt_ * pt_) / r_ - (0.5 * dfn2(r_)) / f2;
    o[3] = (-pr_ * pt_) / r_;
  };
  const k1 = new Float64Array(4);
  const k2 = new Float64Array(4);
  const k3 = new Float64Array(4);
  const k4 = new Float64Array(4);
  const out = new Float64Array(4);
  const step = (r0: number, th0: number, pr0: number, pt0: number, hh: number): void => {
    der(r0, pr0, pt0, k1);
    der(r0 + 0.5 * hh * k1[0]!, pr0 + 0.5 * hh * k1[2]!, pt0 + 0.5 * hh * k1[3]!, k2);
    der(r0 + 0.5 * hh * k2[0]!, pr0 + 0.5 * hh * k2[2]!, pt0 + 0.5 * hh * k2[3]!, k3);
    der(r0 + hh * k3[0]!, pr0 + hh * k3[2]!, pt0 + hh * k3[3]!, k4);
    out[0] = r0 + (hh / 6) * (k1[0]! + 2 * k2[0]! + 2 * k3[0]! + k4[0]!);
    out[1] = th0 + (hh / 6) * (k1[1]! + 2 * k2[1]! + 2 * k3[1]! + k4[1]!);
    out[2] = pr0 + (hh / 6) * (k1[2]! + 2 * k2[2]! + 2 * k3[2]! + k4[2]!);
    out[3] = pt0 + (hh / 6) * (k1[3]! + 2 * k2[3]! + 2 * k3[3]! + k4[3]!);
  };
  if (record) push(r, th);
  let fate: Ray['fate'] = 'trapped';
  const maxTau = 8000;
  while (tau < maxTau) {
    step(r, th, pr, pt, h);
    if (out[0]! < rb && out[2]! < 0) {
      // Land exactly on the base with a shortened step (Newton on the step length).
      let hh = (r - rb) / Math.max(1e-12, -pr);
      for (let it = 0; it < 4; it++) {
        step(r, th, pr, pt, hh);
        hh -= (out[0]! - rb) / out[2]!;
      }
      step(r, th, pr, pt, hh);
      tau += hh;
      r = rb;
      th = out[1]!;
      pr = out[2]!;
      pt = out[3]!;
      berr = Math.max(berr, Math.abs(r * pt - K) / kRef);
      if (record) push(r, th);
      fate = 'ground';
      break;
    }
    tau += h;
    r = out[0]!;
    th = out[1]!;
    pr = out[2]!;
    pt = out[3]!;
    if (r > apex) apex = r;
    berr = Math.max(berr, Math.abs(r * pt - K) / kRef);
    if (record) push(r, th);
    if (r > rm && pr > 0) {
      fate = 'escape';
      if (record) {
        // Carry on a little so the escaping ray is visible on the chart.
        while (r < rm + 250 && tau < maxTau) {
          step(r, th, pr, pt, 4 * h);
          tau += 4 * h;
          r = out[0]!;
          th = out[1]!;
          pr = out[2]!;
          pt = out[3]!;
          push(r, th);
        }
      }
      break;
    }
  }
  if (K === 0) berr = 0;
  if (fate !== 'ground') {
    return { elevDeg, fate, rangeKm: Infinity, apexKm: apex - RE, groupKm: s1 + tau, bouguerErr: berr, ...(record ? { x: xs, y: ys } : {}) };
  }
  // Leg 3: straight line from the base down to the ground (Snell keeps r·p_t).
  const Kv = Math.min(rb * pt, RE);
  const th2 = Math.acos(Math.min(1, Kv / rb)) - Math.acos(Math.min(1, Kv / RE));
  const s2 = Math.sqrt(Math.max(0, rb * rb - Kv * Kv)) - Math.sqrt(Math.max(0, RE * RE - Kv * Kv));
  if (record) {
    const cb = Kv / rb;
    const sb = Math.sqrt(Math.max(0, 1 - cb * cb));
    for (const s of linspace(0, s2, 16).slice(1)) {
      const rr = Math.sqrt(rb * rb + s * s - 2 * rb * s * sb);
      push(rr, th + Math.atan2(s * cb, rb - s * sb));
    }
  }
  return { elevDeg, fate, rangeKm: RE * (th + th2), apexKm: apex - RE, groupKm: s1 + tau + s2, bouguerErr: berr, ...(record ? { x: xs, y: ys } : {}) };
}

/** Ground range (km) or Infinity when the ray does not come back down. */
const rangeOf = (io: Iono, f: number, e: number, p: Profile): number => traceRay(io, f, e, false, p).rangeKm;

export interface Skip {
  skipKm: number; // Infinity: nothing reflects; 0: vertical reflects (no skip zone)
  penetrationDeg: number; // lowest elevation that escapes (90 if none do)
  bestElevDeg: number; // elevation of the skip ray
}

/** Skip distance: the minimum ground range over all reflected rays (scan + bisection + golden section). */
export function skipAt(io: Iono, f: number, p: Profile = makeProfile(io)): Skip {
  if (traceRay(io, f, 90, false, p).fate === 'ground') return { skipKm: 0, penetrationDeg: 90, bestElevDeg: 90 };
  if (traceRay(io, f, 0, false, p).fate !== 'ground') return { skipKm: Infinity, penetrationDeg: 0, bestElevDeg: NaN };
  let lo = 0;
  let hi = 90;
  for (let i = 0; i < 28; i++) {
    const mid = 0.5 * (lo + hi);
    if (traceRay(io, f, mid, false, p).fate === 'ground') lo = mid;
    else hi = mid;
  }
  const bp = lo;
  const els = linspace(1, 0.03, 22).map((u) => bp * (1 - u * u));
  const ds = els.map((e) => rangeOf(io, f, e, p));
  let i0 = 0;
  for (let i = 1; i < ds.length; i++) if (ds[i]! < ds[i0]!) i0 = i;
  const a = els[Math.max(0, i0 - 1)]!;
  const b = i0 + 1 < els.length ? els[i0 + 1]! : bp;
  const g = goldenMin((e) => rangeOf(io, f, e, p), a, b, 1e-4);
  const best = g.f <= ds[i0]! ? g : { x: els[i0]!, f: ds[i0]! };
  return { skipKm: best.f, penetrationDeg: bp, bestElevDeg: best.x };
}

/** Highest frequency at which even the grazing (0°) ray is reflected. */
export function grazingLimit(io: Iono, p: Profile = makeProfile(io)): number {
  let lo = io.foF2;
  let hi = io.foF2 * 12;
  for (let i = 0; i < 40; i++) {
    const mid = 0.5 * (lo + hi);
    if (traceRay(io, mid, 0, false, p).fate === 'ground') lo = mid;
    else hi = mid;
    if (hi - lo < 1e-5 * lo) break;
  }
  return lo;
}

/** MUF for a ground range: the frequency whose skip distance equals the range (bisection on f). */
export function mufFor(io: Iono, rangeKm: number, p: Profile = makeProfile(io), fg = grazingLimit(io, p)): { muf: number; reachable: boolean; maxRange: number } {
  const top = skipAt(io, fg * (1 - 1e-6), p).skipKm;
  if (top < rangeKm) return { muf: fg, reachable: false, maxRange: top };
  let lo = io.foF2;
  let hi = fg * (1 - 1e-6);
  for (let i = 0; i < 40 && hi - lo > 2e-4 * lo; i++) {
    const mid = 0.5 * (lo + hi);
    if (skipAt(io, mid, p).skipKm < rangeKm) lo = mid;
    else hi = mid;
  }
  return { muf: 0.5 * (lo + hi), reachable: true, maxRange: top };
}

/** Croft & Hoogasian (1968) closed-form ground range for a quasi-parabolic layer. */
export function qpRangeExact(io: Iono, fMHz: number, elevDeg: number): number {
  const rm = RE + io.hm;
  const rb = rm - io.ym;
  const b0 = (elevDeg * Math.PI) / 180;
  const K = RE * Math.cos(b0);
  const q = (io.foF2 * rb) / (fMHz * io.ym);
  const A = 1 - (io.foF2 / fMHz) ** 2 + q * q;
  const B = -2 * rm * q * q;
  const C = q * q * rm * rm - K * K;
  const disc = B * B - 4 * A * C;
  if (!(disc > 0)) return Infinity;
  const gam = Math.acos(K / rb);
  const sC = Math.sqrt(C);
  const thLayer = ((2 * K) / sC) * Math.log((2 * C / rb + B + 2 * sC * Math.sin(gam)) / Math.sqrt(disc));
  return RE * (2 * (gam - b0) + thLayer);
}

const ioFrom = (inp: Record<string, unknown>): Iono => ({
  foF2: inp.foF2 as number,
  hm: inp.hmF2 as number,
  ym: inp.ym as number,
  layer: (inp.layer as string) === 'qp' ? 'qp' : 'chapman',
});

export const skywaveTool: ToolDef = {
  id: 'skywave',
  title: 'HF skywave ray tracer',
  category: 'propagation',
  problem: 'On shortwave, which frequency gets from here to there off the ionosphere, and where is the skip zone?',
  technique: 'RK4 ray tracing through a spherical Chapman or quasi-parabolic layer; bisection for skip distance and MUF',
  keywords: ['hf', 'shortwave', 'ionosphere', 'skip', 'muf', 'f2 layer', 'nvis', 'ray tracing', 'foF2', 'propagation', 'skywave'],
  fields: [
    { kind: 'number', key: 'freq', label: 'Operating frequency', unit: 'MHz', min: 1, max: 30, step: 0.01, default: 14.1 },
    { kind: 'number', key: 'foF2', label: 'Critical frequency foF2', unit: 'MHz', help: 'The highest frequency the layer reflects straight up (from an ionosonde).', min: 0.5, max: 15, step: 0.01, default: 7 },
    { kind: 'number', key: 'hmF2', label: 'Peak height hmF2', unit: 'km', min: 200, max: 450, step: 1, default: 300 },
    { kind: 'number', key: 'ym', label: 'Layer semi-thickness', unit: 'km', help: 'Half-thickness of the parabolic layer; a Chapman layer uses scale height H = ym/2 (same curvature at the peak).', min: 20, max: 150, step: 1, default: 100 },
    {
      kind: 'select',
      key: 'layer',
      label: 'Layer shape',
      options: [
        { value: 'chapman', label: 'Chapman (α) layer' },
        { value: 'qp', label: 'Quasi-parabolic' },
      ],
      default: 'chapman',
    },
    { kind: 'number', key: 'range', label: 'Path length for the MUF', unit: 'km', min: 100, max: 4000, step: 1, default: 1500 },
    { kind: 'number', key: 'elevMin', label: 'Lowest elevation in the fan', unit: '°', min: 0, max: 90, step: 0.1, default: 2 },
    { kind: 'number', key: 'elevMax', label: 'Highest elevation in the fan', unit: '°', min: 0, max: 90, step: 0.1, default: 60 },
    { kind: 'number', key: 'rays', label: 'Rays in the fan', min: 5, max: 60, integer: true, default: 20 },
  ],
  presets: [
    { name: 'Daytime mid-latitude, 20 m band', values: { freq: 14.1, foF2: 7, hmF2: 300, ym: 100, layer: 'chapman', range: 1500, elevMin: 2, elevMax: 60, rays: 20 } },
    { name: 'Night, 40 m band', values: { freq: 7.1, foF2: 3, hmF2: 350, ym: 80, layer: 'chapman', range: 2500, elevMin: 2, elevMax: 70, rays: 24 } },
    { name: 'Solar maximum, 10 m band', values: { freq: 28.5, foF2: 12, hmF2: 320, ym: 110, layer: 'qp', range: 3000, elevMin: 0, elevMax: 40, rays: 30 } },
    { name: 'NVIS, 80 m band (near vertical)', values: { freq: 3.6, foF2: 5, hmF2: 280, ym: 90, layer: 'chapman', range: 200, elevMin: 50, elevMax: 90, rays: 15 } },
  ],
  run(inp) {
    const r = emptyResult();
    const f = num(inp, 'freq');
    const io = ioFrom(inp);
    io.layer = str(inp, 'layer') === 'qp' ? 'qp' : 'chapman';
    const D = num(inp, 'range');
    const eMin = num(inp, 'elevMin');
    const eMax = num(inp, 'elevMax');
    const nRays = num(inp, 'rays');
    if (eMax <= eMin) throw new Error('The highest elevation must be above the lowest elevation.');
    if (io.layer === 'qp' && io.hm - io.ym < 80) throw new Error(`The layer base (hmF2 − ym = ${io.hm - io.ym} km) is below 80 km; use a thinner layer or a higher peak.`);
    const p = makeProfile(io);
    const baseKm = p.rb - RE;

    // Fan of rays for the picture.
    const fan = linspace(eMin, eMax, nRays).map((e) => traceRay(io, f, e, true, p));
    // Ground range against elevation.
    const scanE = linspace(0, 90, 91);
    const scan = scanE.map((e) => traceRay(io, f, e, false, p));
    const sk = skipAt(io, f, p);
    const fg = grazingLimit(io, p);
    const mf = mufFor(io, D, p, fg);
    // MUF against range from the skip distance of a set of frequencies.
    const mufCurve = linspace(0.02, 0.999, 16)
      .map((t) => io.foF2 + (fg - io.foF2) * (1 - (1 - t) ** 2))
      .map((ff) => ({ f: ff, d: skipAt(io, ff, p).skipKm }))
      .filter((q) => Number.isFinite(q.d));
    const nm = 1.24e10 * io.foF2 * io.foF2;
    const vert = traceRay(io, Math.min(f, io.foF2 * 0.999), 90, false, p);
    const maxB = Math.max(...fan.map((q) => q.bouguerErr), ...scan.map((q) => q.bouguerErr));
    const reflected = scan.filter((q) => q.fate === 'ground');
    const sec = mf.muf / io.foF2;

    r.metrics.push(
      metric(`MUF for ${fx(D, 0)} km`, mf.muf, 'MHz', mf.reachable ? `FOT (85 %) ≈ ${fx(0.85 * mf.muf, 1)} MHz` : 'path longer than one hop'),
      metric(
        `Skip distance at ${fx(f, 2)} MHz`,
        Number.isFinite(sk.skipKm) ? (sk.skipKm === 0 ? 'none' : fx(sk.skipKm, 0)) : 'no skywave',
        Number.isFinite(sk.skipKm) && sk.skipKm > 0 ? 'km' : undefined,
        sk.skipKm === 0 ? 'f below foF2: reflects even straight up' : Number.isFinite(sk.skipKm) ? `skip ray leaves at ${fx(sk.bestElevDeg, 1)}°` : 'all rays pass through the layer',
      ),
      metric('Penetration angle', sk.penetrationDeg >= 90 ? 'none' : fx(sk.penetrationDeg, 2), sk.penetrationDeg >= 90 ? undefined : '°', 'rays above it escape to space'),
      metric('Grazing-ray limit', fg, 'MHz', 'highest frequency any one-hop path can use'),
      metric('Peak electron density', nm.toExponential(2), 'm⁻³'),
      metric('Bouguer invariant drift', maxB.toExponential(1), '', 'max relative change of r·n·cos β along the rays'),
    );

    const v1 = fan.find((q) => q.fate === 'ground');
    r.steps.push(
      `Peak density N_m = 1.24·10¹⁰ · foF2² = 1.24·10¹⁰ · ${fx(io.foF2, 2)}² = ${nm.toExponential(3)} m⁻³ at ${fx(io.hm, 0)} km; the ${io.layer === 'qp' ? 'quasi-parabolic layer starts' : 'Chapman layer (H = ' + fx(io.ym / 2, 1) + ' km) is cut off'} at ${fx(baseKm, 0)} km.`,
      `Refractive index n² = 1 − f_N²/f². At ${fx(f, 2)} MHz the layer's lowest n² is 1 − ${fx(io.foF2, 2)}²/${fx(f, 2)}² = ${fx(1 - (io.foF2 / f) ** 2, 4)}${f < io.foF2 ? ' (negative, so a vertical ray turns where f_N = f, at ' + fx(vert.apexKm, 1) + ' km)' : ' (positive, so a vertical ray goes straight through)'}.`,
      v1
        ? `Example: the ${fx(v1.elevDeg, 1)}° ray enters at ${fx(baseKm, 0)} km, RK4 with group path step ${fx(Math.min(4, Math.max(0.25, io.ym / 40)), 2)} km bends it to an apex of ${fx(v1.apexKm, 1)} km, and it lands ${fx(v1.rangeKm, 0)} km away after ${fx(v1.groupKm, 0)} km of group path.`
        : `None of the fan rays (${fx(eMin, 1)}–${fx(eMax, 1)}°) comes back down at ${fx(f, 2)} MHz.`,
      sk.penetrationDeg < 90 && Number.isFinite(sk.skipKm)
        ? `Bisection on elevation finds the penetration angle ${fx(sk.penetrationDeg, 3)}°. Scanning below it and refining by golden section gives the minimum ground range, the skip distance ${fx(sk.skipKm, 0)} km at ${fx(sk.bestElevDeg, 2)}°.`
        : sk.skipKm === 0
          ? `Every elevation up to 90° reflects because ${fx(f, 2)} MHz < foF2, so there is no skip zone (NVIS works).`
          : `Even the 0° ray escapes: ${fx(f, 2)} MHz is above the grazing limit ${fx(fg, 2)} MHz, so there is no one-hop skywave.`,
      `MUF by bisection on frequency until the skip distance equals ${fx(D, 0)} km: ${fx(mf.muf, 3)} MHz, i.e. foF2 × ${fx(sec, 3)} (the effective secant factor).`,
      `Bouguer check: r·n·cos β = ${fx(RE, 0)}·cos β₀ should stay constant; the worst relative drift over ${fan.length + scan.length} traced rays is ${maxB.toExponential(2)}.`,
    );

    const proj = 'Distance along the ground (km)';
    r.charts.push(
      {
        kind: 'xy',
        title: `Ray fan at ${fx(f, 2)} MHz (Earth unrolled flat: x = R·θ, y = height)`,
        xLabel: proj,
        yLabel: 'Height (km)',
        yMin: 0,
        series: fan.map((q, i): Series => ({ name: `${fx(q.elevDeg, 1)}°${q.fate === 'ground' ? '' : ' (escapes)'}`, x: q.x ?? [], y: q.y ?? [], tone: q.fate === 'ground' ? i % 4 : 5 })),
        hlines: [
          { y: io.hm, label: 'hmF2' },
          { y: baseKm, label: 'layer base' },
        ],
      },
    );
    const hs = linspace(Math.max(0, baseKm - 20), io.hm + 3 * io.ym, 120);
    r.charts.push({
      kind: 'xy',
      title: 'Ionosphere: plasma frequency against height',
      xLabel: 'Plasma frequency f_N (MHz)',
      yLabel: 'Height (km)',
      series: [{ name: io.layer === 'qp' ? 'quasi-parabolic' : 'Chapman', x: hs.map((h) => Math.sqrt(p.fn2(RE + h))), y: hs }],
      markers: [
        { x: f, label: `f = ${fx(f, 1)} MHz` },
        { x: io.foF2, label: 'foF2' },
      ],
    });
    const yCap = Number.isFinite(sk.skipKm) && reflected.length ? Math.min(8000, Math.max(3 * Math.max(sk.skipKm, 500), ...reflected.filter((q) => q.elevDeg < 3).map((q) => q.rangeKm))) : 8000;
    r.charts.push({
      kind: 'xy',
      title: 'Ground range against elevation',
      xLabel: 'Elevation angle (°)',
      yLabel: 'Ground range (km)',
      yMin: 0,
      yMax: yCap,
      series: [{ name: 'one hop', x: reflected.map((q) => q.elevDeg), y: reflected.map((q) => Math.min(q.rangeKm, yCap)) }],
      ...(Number.isFinite(sk.skipKm) && sk.skipKm > 0 ? { hlines: [{ y: sk.skipKm, label: `skip ${fx(sk.skipKm, 0)} km` }] } : {}),
      ...(sk.penetrationDeg < 90 && sk.penetrationDeg > 0 ? { markers: [{ x: sk.penetrationDeg, label: 'penetration' }] } : {}),
    });
    r.charts.push({
      kind: 'xy',
      title: 'Maximum usable frequency against path length',
      xLabel: 'Ground range (km)',
      yLabel: 'MUF (MHz)',
      series: [
        { name: 'MUF (one hop)', x: [0, ...mufCurve.map((q) => q.d)], y: [io.foF2, ...mufCurve.map((q) => q.f)] },
        { name: 'FOT (0.85 × MUF)', x: [0, ...mufCurve.map((q) => q.d)], y: [0.85 * io.foF2, ...mufCurve.map((q) => 0.85 * q.f)], style: 'dash', tone: 1 },
      ],
      markers: [{ x: D, label: `${fx(D, 0)} km` }],
      hlines: [{ y: f, label: 'operating f' }],
    });
    r.tables.push({
      title: 'Rays in the fan',
      columns: ['Elevation (°)', 'Fate', 'Ground range (km)', 'Apex (km)', 'Group path (km)', 'Bouguer drift'],
      rows: fan.map((q) => [fx(q.elevDeg, 1), q.fate === 'ground' ? 'returns' : q.fate === 'escape' ? 'escapes' : 'trapped', q.fate === 'ground' ? fx(q.rangeKm, 0) : '—', fx(q.apexKm, 1), fx(q.groupKm, 0), q.bouguerErr.toExponential(1)]),
    });
    if (!mf.reachable) r.warnings.push(`${fx(D, 0)} km is longer than the longest one-hop path (${fx(mf.maxRange, 0)} km at the grazing limit); real links use two hops. The MUF shown is the grazing-ray limit.`);
    if (!Number.isFinite(sk.skipKm)) r.warnings.push(`${fx(f, 2)} MHz is above the grazing-ray limit ${fx(fg, 2)} MHz: no ray of any elevation comes back (no skywave).`);
    else if (f > mf.muf && mf.reachable) r.warnings.push(`${fx(f, 2)} MHz is above the ${fx(D, 0)} km MUF: the receiver is inside the skip zone.`);
    if (f < 0.5 * mf.muf) r.warnings.push('Operating far below the MUF: in practice D-layer absorption (not modelled) grows roughly as 1/f².');
    r.warnings.push('No geomagnetic field and no collisions: o- and x-mode splitting and absorption are ignored.');
    r.outputs = { mufMHz: mf.muf, ...(Number.isFinite(sk.skipKm) ? { skipKm: sk.skipKm } : {}), freqMHz: f, rangeKm: D };
    r.data = {
      fan: fan.map((q) => ({ elevDeg: q.elevDeg, fate: q.fate, rangeKm: Number.isFinite(q.rangeKm) ? q.rangeKm : null, apexKm: q.apexKm, groupKm: q.groupKm })),
      rangeVsElevation: scan.map((q) => ({ elevDeg: q.elevDeg, rangeKm: Number.isFinite(q.rangeKm) ? q.rangeKm : null })),
      mufVsRange: mufCurve,
      skip: sk,
      grazingLimitMHz: fg,
    };
    return r;
  },
  method: [
    'The ionosphere is a single F2 layer that depends on height only, over a spherical Earth of radius 6371 km. The plasma frequency is f_N² = foF2²·exp(½(1 − z − e^−z)) with z = (h − hmF2)/H for a Chapman layer (H = ym/2), or f_N² = foF2²·[1 − ((r − r_m)/y_m)²(r_b/r)²] for the quasi-parabolic layer of Croft & Hoogasian. The refractive index is n² = 1 − f_N²/f²: no Earth magnetic field and no collisions, so there is one mode and no absorption.',
    'Below the layer a ray is a straight line, worked out exactly. Inside, the ray equations are integrated by fourth-order Runge–Kutta in polar coordinates with the group path τ as the parameter: dr/dτ = p_r, dθ/dτ = p_t/r, dp_r/dτ = p_t²/r + ½ dn²/dr, dp_t/dτ = −p_r p_t/r, where (p_r, p_t) = n(sin β, cos β). These are smooth through the reflection point, and the final step is shortened by Newton iteration so the ray leaves the layer exactly at its base. Bouguer\'s law r·n·cos β = R·cos β₀ is not built in; it is checked along every ray as a measure of integration error.',
    'A ray escapes if it rises above the peak still going up, since n only increases from there. The penetration angle is found by bisection on elevation. The skip distance is the smallest ground range among the reflected rays: a scan packed toward the penetration angle, then golden-section refinement. The MUF for a path is the frequency whose skip distance equals that path, found by bisection on frequency; the MUF-against-range curve is the skip distance for a set of frequencies between foF2 and the grazing-ray limit.',
    'The ray-fan picture unrolls the Earth flat: x is distance along the ground (R·θ) and y is height above it, so the ground is the x-axis and straight free-space rays appear slightly curved upward.',
  ],
  limits: [
    'One smooth layer; no E or F1 layer, no tilts or horizontal gradients, no multi-hop paths.',
    'No magnetic field (o/x splitting) and no collisions (no absorption); signal strength is not computed.',
    'Validated against vertical-incidence reflection at f_N = f, the secant law for a thin layer, and the Croft–Hoogasian closed-form ground range for the quasi-parabolic layer (agreement better than 1 %).',
  ],
  references: [
    'K. Davies, Ionospheric Radio, Peter Peregrinus (IEE) 1990, ch. 5–6.',
    'T. A. Croft, H. Hoogasian, "Exact ray calculations in a quasi-parabolic ionosphere with no magnetic field", Radio Science 3(1), 69–74, 1968.',
    'J. Haselgrove, "Ray theory and a new method for ray tracing", Report of Conference on the Physics of the Ionosphere, Physical Society London 1955, 355–364.',
    'ITU-R P.533, Method for the prediction of the performance of HF circuits.',
  ],
  chains: [
    { to: 'link', label: 'Budget a link at the optimum working frequency', map: (o) => ({ freq: Number((0.85 * o.mufMHz!).toFixed(3)) }) },
  ],
};
