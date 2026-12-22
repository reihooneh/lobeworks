// Tool: path profile, Fresnel clearance and multiple knife-edge diffraction
// (Deygout, with Bullington for comparison).
import { num, str, tab } from '../core/validate.js';
import { knifeEdgeLoss } from '../core/special.js';
import { fx, linspace, metric } from './common.js';
import { emptyResult, type ToolDef } from './types.js';

const C0 = 299792458;
export const EARTH_R = 6371e3;

/** Earth bulge in metres at distances d1, d2 (m) from the ends, effective factor k. */
export const earthBulge = (d1: number, d2: number, k: number): number => (d1 * d2) / (2 * k * EARTH_R);

/** First Fresnel zone radius in metres. */
export const fresnelRadius = (lam: number, d1: number, d2: number): number => Math.sqrt((lam * d1 * d2) / (d1 + d2));

/** Fresnel–Kirchhoff parameter for an obstacle h metres above the line (negative below). */
export const fresnelV = (h: number, lam: number, d1: number, d2: number): number => h * Math.sqrt((2 * (d1 + d2)) / (lam * d1 * d2));

export interface Path {
  x: number[]; // distance from the first point, m
  g: number[]; // terrain height plus Earth bulge, m
  hA: number; // transmitter antenna height above datum (m)
  hB: number; // receiver antenna height above datum (m)
  lam: number;
}

export interface Edge {
  index: number;
  v: number;
  loss: number;
  h: number; // height above the (sub-)path line, m
  from: number;
  to: number;
  level: 'main' | 'sub';
}

const endH = (p: Path, i: number): number => (i === 0 ? p.hA : i === p.x.length - 1 ? p.hB : p.g[i]!);

function maxV(p: Path, i0: number, i1: number): { j: number; v: number; h: number } | null {
  if (i1 - i0 < 2) return null;
  const xa = p.x[i0]!;
  const xb = p.x[i1]!;
  const ha = endH(p, i0);
  const hb = endH(p, i1);
  let best: { j: number; v: number; h: number } | null = null;
  for (let j = i0 + 1; j < i1; j++) {
    const d1 = p.x[j]! - xa;
    const d2 = xb - p.x[j]!;
    const line = ha + ((hb - ha) * d1) / (d1 + d2);
    const h = p.g[j]! - line;
    const v = fresnelV(h, p.lam, d1, d2);
    if (!best || v > best.v) best = { j, v, h };
  }
  return best;
}

/** Deygout (1966) / ITU-R P.526 multiple knife edges: main edge by largest v,
 *  then the largest-v edge on each side of it; at most three edges. */
export function deygout(p: Path): { total: number; edges: Edge[] } {
  const edges: Edge[] = [];
  const n = p.x.length - 1;
  const visit = (i0: number, i1: number, depth: number) => {
    const m = maxV(p, i0, i1);
    if (!m) return;
    const loss = knifeEdgeLoss(m.v);
    if (loss <= 0) return;
    edges.push({ index: m.j, v: m.v, loss, h: m.h, from: i0, to: i1, level: depth === 0 ? 'main' : 'sub' });
    if (depth === 0) {
      visit(i0, m.j, 1);
      visit(m.j, i1, 1);
    }
  };
  visit(0, n, 0);
  return { total: edges.reduce((s, e) => s + e.loss, 0), edges };
}

/** Bullington single equivalent edge (ITU-R P.526-13 §4.5.2 form). */
export function bullington(p: Path): { loss: number; v: number; dBull: number; hBull: number; los: boolean } {
  const n = p.x.length - 1;
  const D = p.x[n]!;
  const A = p.hA;
  const B = p.hB;
  if (n < 2) return { loss: 0, v: -Infinity, dBull: D / 2, hBull: (A + B) / 2, los: true };
  const str = (B - A) / D;
  let stim = -Infinity;
  for (let i = 1; i < n; i++) stim = Math.max(stim, (p.g[i]! - A) / p.x[i]!);
  if (stim < str) {
    const m = maxV(p, 0, n)!;
    return { loss: knifeEdgeLoss(m.v), v: m.v, dBull: p.x[m.j]!, hBull: p.g[m.j]!, los: true };
  }
  let srim = -Infinity;
  for (let i = 1; i < n; i++) srim = Math.max(srim, (p.g[i]! - B) / (D - p.x[i]!));
  const db = (B - A + srim * D) / (stim + srim);
  const hb = A + stim * db;
  const line = (A * (D - db) + B * db) / D;
  const v = fresnelV(hb - line, p.lam, db, D - db);
  return { loss: knifeEdgeLoss(v), v, dBull: db, hBull: hb, los: false };
}

/** Build the path from a profile table [km, m]; throws if distances do not increase. */
export function buildPath(rows: number[][], h1: number, h2: number, k: number, freqMHz: number): Path & { bulge: number[]; h: number[]; d0: number } {
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1]![0]!;
    const b = rows[i]![0]!;
    if (!(b > a)) throw new Error(`Profile distances must increase from row to row: row ${i + 1} (${b} km) is not beyond row ${i} (${a} km).`);
  }
  const d0 = rows[0]![0]!;
  const x = rows.map((r) => (r[0]! - d0) * 1000);
  const D = x[x.length - 1]!;
  const h = rows.map((r) => r[1]!);
  const bulge = x.map((xi) => earthBulge(xi, D - xi, k));
  const g = h.map((hi, i) => hi + bulge[i]!);
  return { x, g, h, bulge, d0, hA: h[0]! + h1, hB: h[h.length - 1]! + h2, lam: C0 / (freqMHz * 1e6) };
}

const profile = (...pts: [number, number][]): number[][] => pts.map(([d, h]) => [d, h]);

export const terrainTool: ToolDef = {
  id: 'terrain',
  title: 'Path profile & diffraction',
  category: 'propagation',
  problem: 'Is there a hill in the way, and how much signal does it cost?',
  technique: 'Earth bulge with effective k, first Fresnel zone clearance, Deygout multiple knife-edge diffraction (ITU-R P.526) with Bullington for comparison',
  keywords: ['terrain', 'profile', 'fresnel zone', 'clearance', 'line of sight', 'diffraction', 'knife edge', 'deygout', 'bullington', 'earth bulge', 'k factor', 'hill', 'p.526'],
  fields: [
    { kind: 'number', key: 'freq', label: 'Frequency', unit: 'MHz', min: 10, max: 100000, step: 0.001, default: 900 },
    { kind: 'number', key: 'h1', label: 'Transmit antenna height', unit: 'm', help: 'Above the ground at the first profile point.', min: 0, max: 1000, step: 0.1, default: 20 },
    { kind: 'number', key: 'h2', label: 'Receive antenna height', unit: 'm', help: 'Above the ground at the last profile point.', min: 0, max: 1000, step: 0.1, default: 20 },
    { kind: 'number', key: 'k', label: 'Effective Earth-radius factor k', help: '4/3 for a standard atmosphere; lower (0.5–1) for sub-refraction fades.', min: 0.5, max: 4, step: 0.01, default: 4 / 3 },
    {
      kind: 'table',
      key: 'profile',
      label: 'Terrain profile',
      help: 'Distance along the path and ground (or rooftop) height above sea level. Distances must increase.',
      columns: [
        { key: 'd', label: 'distance', unit: 'km', min: 0, max: 200, step: 0.001 },
        { key: 'h', label: 'height', unit: 'm', min: -100, max: 9000, step: 0.1 },
      ],
      minRows: 2,
      maxRows: 200,
      default: profile([0, 100], [4, 105], [8, 142], [11, 110], [14, 100], [17, 138], [21, 105], [25, 100]),
    },
    {
      kind: 'select',
      key: 'method',
      label: 'Diffraction method',
      options: [
        { value: 'deygout', label: 'Deygout (up to 3 edges)' },
        { value: 'bullington', label: 'Bullington (one equivalent edge)' },
      ],
      default: 'deygout',
    },
  ],
  presets: [
    { name: 'Clear 7 GHz path over sea, 40 km', values: { freq: 7000, h1: 40, h2: 40, k: 4 / 3, method: 'deygout', profile: profile([0, 30], [2, 0], [6, 0], [10, 0], [14, 0], [18, 0], [22, 0], [26, 0], [30, 0], [34, 0], [38, 0], [40, 25]) } },
    { name: 'Single ridge, 450 MHz, 30 km', values: { freq: 450, h1: 25, h2: 15, k: 4 / 3, method: 'deygout', profile: profile([0, 150], [3, 135], [6, 130], [9, 140], [12, 138], [14, 165], [16, 132], [19, 130], [22, 125], [26, 132], [30, 140]) } },
    { name: 'Two hills, 900 MHz, 25 km', values: { freq: 900, h1: 20, h2: 20, k: 4 / 3, method: 'deygout', profile: profile([0, 100], [4, 105], [8, 142], [11, 110], [14, 100], [17, 138], [21, 105], [25, 100]) } },
    { name: 'Urban rooftop link, 5.8 GHz, 2 km', values: { freq: 5800, h1: 6, h2: 5, k: 4 / 3, method: 'deygout', profile: profile([0, 30], [0.3, 22], [0.6, 35], [0.9, 28], [1.2, 41], [1.5, 25], [1.8, 20], [2, 32]) } },
  ],
  run(inp) {
    const r = emptyResult();
    const fMHz = num(inp, 'freq');
    const k = num(inp, 'k');
    const method = str(inp, 'method');
    const P = buildPath(tab(inp, 'profile'), num(inp, 'h1'), num(inp, 'h2'), k, fMHz);
    const n = P.x.length - 1;
    const D = P.x[n]!;
    const lam = P.lam;
    const losAt = (x: number) => P.hA + ((P.hB - P.hA) * x) / D;

    // Fine grid for clearance and the chart (terrain interpolated linearly).
    const grid = linspace(0, D, 241);
    const all = Array.from(new Set([...grid, ...P.x])).sort((a, b) => a - b);
    let seg = 0;
    const gAt = (x: number) => {
      while (seg < n - 1 && P.x[seg + 1]! < x) seg++;
      const xa = P.x[seg]!;
      const xb = P.x[seg + 1]!;
      const t = xb > xa ? Math.min(1, Math.max(0, (x - xa) / (xb - xa))) : 0;
      return P.h[seg]! + t * (P.h[seg + 1]! - P.h[seg]!) + earthBulge(x, D - x, k);
    };
    const gAll = all.map(gAt);
    let minClr = Infinity;
    let minClrX = D / 2;
    all.forEach((x, i) => {
      if (x <= 0 || x >= D) return;
      const c = (losAt(x) - gAll[i]!) / fresnelRadius(lam, x, D - x);
      if (c < minClr) {
        minClr = c;
        minClrX = x;
      }
    });

    const dey = deygout(P);
    const bul = bullington(P);
    const loss = method === 'bullington' ? bul.loss : dey.total;
    const mid = D / 2;
    const f1Mid = fresnelRadius(lam, mid, mid);
    const bulgeMid = earthBulge(mid, mid, k);

    r.metrics.push(
      metric('Diffraction loss', loss, 'dB', method === 'bullington' ? 'Bullington' : `Deygout, ${dey.edges.length} edge(s)`),
      metric(method === 'bullington' ? 'Deygout gives' : 'Bullington gives', method === 'bullington' ? dey.total : bul.loss, 'dB'),
      metric('Worst clearance', minClr, 'F₁', minClr >= 0.6 ? 'clear (≥ 0.6 F₁)' : minClr >= 0 ? 'partly obstructed' : 'line of sight blocked'),
      metric('Path length', D / 1000, 'km', '', 3),
      metric('First Fresnel radius at mid-path', f1Mid, 'm'),
      metric('Earth bulge at mid-path', bulgeMid, 'm', `k = ${fx(k, 2)}`),
    );

    r.steps.push(
      `λ = c/f = ${fx(lam, 4)} m. Path ${fx(D / 1000, 3)} km; antennas at ${fx(P.hA, 1)} m and ${fx(P.hB, 1)} m above datum.`,
      `Earth bulge h_b = d₁d₂/(2kR) with kR = ${fx(k, 3)} × 6371 km = ${fx((k * EARTH_R) / 1000, 0)} km: at mid-path ${fx(mid, 0)} × ${fx(mid, 0)} / (2 × ${fx(k * EARTH_R, 0)}) = ${fx(bulgeMid, 2)} m, added to every terrain height.`,
      `First Fresnel radius F₁ = √(λd₁d₂/D) = √(${fx(lam, 4)} × ${fx(mid, 0)} × ${fx(mid, 0)} / ${fx(D, 0)}) = ${fx(f1Mid, 2)} m at mid-path.`,
      `Worst clearance at ${fx((P.d0 * 1000 + minClrX) / 1000, 3)} km: (line − terrain)/F₁ = ${fx(minClr, 3)}${minClr >= 0.6 ? ', more than the 0.6 F₁ usually asked for' : minClr >= 0 ? ', inside the first Fresnel zone' : ', the terrain cuts the line of sight'}.`,
    );
    const main = dey.edges.find((e) => e.level === 'main');
    if (main) {
      const d1 = P.x[main.index]!;
      const d2 = D - d1;
      r.steps.push(
        `Main edge (largest v) at ${fx(P.d0 + d1 / 1000, 3)} km: h = ${fx(main.h, 2)} m relative to the line, v = h√(2D/(λd₁d₂)) = ${fx(main.v, 3)}, J(v) = 6.9 + 20·log10(√((v−0.1)²+1) + v − 0.1) = ${fx(main.loss, 2)} dB.`,
      );
      const subs = dey.edges.filter((e) => e.level === 'sub');
      if (subs.length) {
        r.steps.push(
          `Sub-paths to the main edge: ${subs.map((e) => `edge at ${fx(P.d0 + P.x[e.index]! / 1000, 3)} km, v = ${fx(e.v, 3)}, J = ${fx(e.loss, 2)} dB`).join('; ')}. Deygout total ${dey.edges.map((e) => fx(e.loss, 2)).join(' + ')} = ${fx(dey.total, 2)} dB.`,
        );
      } else r.steps.push(`Neither sub-path has an edge with v > −0.78, so the Deygout total is the main edge alone: ${fx(dey.total, 2)} dB.`);
    } else r.steps.push('No point reaches v > −0.78 (about 0.55 F₁ clearance): no knife-edge loss.');
    r.steps.push(
      bul.los
        ? `Bullington: every point is below the line of sight, so the single edge is the largest-v point, v = ${fx(bul.v, 3)}, loss ${fx(bul.loss, 2)} dB.`
        : `Bullington: the steepest horizon rays from each end cross at ${fx(P.d0 + bul.dBull / 1000, 3)} km, ${fx(bul.hBull, 1)} m; this equivalent edge has v = ${fx(bul.v, 3)} and J(v) = ${fx(bul.loss, 2)} dB.`,
    );

    // Charts.
    const xKm = all.map((x) => P.d0 + x / 1000);
    const los = all.map(losAt);
    const f1 = all.map((x) => (x <= 0 || x >= D ? 0 : fresnelRadius(lam, x, D - x)));
    r.charts.push({
      kind: 'xy',
      title: 'Path profile',
      xLabel: 'Distance (km)',
      yLabel: 'Height (m)',
      series: [
        { name: 'terrain + Earth bulge', x: xKm, y: gAll, style: 'area', tone: 2 },
        { name: 'terrain (flat map)', x: P.x.map((x) => P.d0 + x / 1000), y: P.h, style: 'dash', tone: 3 },
        { name: 'line of sight', x: xKm, y: los, tone: 0 },
        { name: 'Fresnel zone upper', x: xKm, y: los.map((l, i) => l + f1[i]!), style: 'dash', tone: 1 },
        { name: 'Fresnel zone lower', x: xKm, y: los.map((l, i) => l - f1[i]!), style: 'dash', tone: 1 },
        { name: 'antennas', x: [P.d0, P.d0 + D / 1000], y: [P.hA, P.hB], style: 'points', tone: 0 },
      ],
      markers: dey.edges.map((e, i) => ({ x: P.d0 + P.x[e.index]! / 1000, label: `edge ${i + 1}: ${fx(e.loss, 1)} dB` })),
    });
    r.charts.push({
      kind: 'bar',
      title: 'Diffraction loss per edge',
      yLabel: 'Loss (dB)',
      bars: [
        ...dey.edges.map((e, i) => ({ label: `Deygout edge ${i + 1} (${fx(P.d0 + P.x[e.index]! / 1000, 2)} km)`, value: e.loss, tone: e.level === 'main' ? 0 : 1 })),
        { label: 'Deygout total', value: dey.total, tone: 2 },
        { label: 'Bullington', value: bul.loss, tone: 3 },
      ],
    });
    r.tables.push({
      title: 'Profile with Earth bulge and clearance',
      columns: ['km', 'ground (m)', 'bulge (m)', 'effective (m)', 'line of sight (m)', 'F₁ (m)', 'clearance (F₁)'],
      rows: P.x.map((x, i) => {
        const f = x > 0 && x < D ? fresnelRadius(lam, x, D - x) : 0;
        return [fx(P.d0 + x / 1000, 3), fx(P.h[i]!, 1), fx(P.bulge[i]!, 2), fx(P.g[i]!, 1), fx(losAt(x), 1), fx(f, 2), f > 0 ? fx((losAt(x) - P.g[i]!) / f, 2) : '—'];
      }),
    });
    if (dey.edges.length) {
      r.tables.push({
        title: 'Deygout edges',
        columns: ['edge', 'km', 'h above line (m)', 'v', 'J(v) dB'],
        rows: dey.edges.map((e, i) => [i + 1 + (e.level === 'main' ? ' (main)' : ''), fx(P.d0 + P.x[e.index]! / 1000, 3), fx(e.h, 2), fx(e.v, 3), fx(e.loss, 2)]),
      });
    }

    if (minClr >= 0 && minClr < 0.6) r.warnings.push('The line of sight is open but the first Fresnel zone is partly blocked; expect a few dB of loss and more fading at low k.');
    if (dey.edges.length >= 2 && Math.abs(dey.total - bul.loss) > 6) r.warnings.push(`Deygout and Bullington differ by ${fx(Math.abs(dey.total - bul.loss), 1)} dB: Deygout tends to overestimate closely spaced edges, Bullington underestimates multiple edges. The truth usually lies between.`);
    if (k < 1) r.warnings.push('A k below 1 models sub-refraction, the condition used to size clearance for rare deep fades.');
    if (n < 4 && D > 5000) r.warnings.push('Very few profile points for this path length: hills between the points are missed.');
    r.warnings.push('Knife-edge loss treats every obstacle as a thin screen; rounded hills and buildings lose a few dB more (ITU-R P.526 rounded-obstacle method).');

    r.outputs = { diffLossDb: loss, distKm: D / 1000, clearance: minClr, freqMHz: fMHz };
    r.data = {
      distanceKm: P.x.map((x) => P.d0 + x / 1000),
      groundM: P.h,
      bulgeM: P.bulge,
      effectiveM: P.g,
      deygout: dey,
      bullington: bul,
      minClearance: minClr,
    };
    return r;
  },
  method: [
    'The terrain is drawn on a flat page but the Earth curves away, so every point is raised by the bulge h_b = d₁d₂/(2kR), with R = 6371 km and k the effective-radius factor that accounts for the bending of radio waves in the atmosphere (k = 4/3 in a standard atmosphere). The line of sight joins the two antennas.',
    'The first Fresnel zone has radius F₁ = √(λd₁d₂/(d₁+d₂)). A path is normally called clear when all terrain stays at least 0.6 F₁ below the line; clearance is reported as (line − terrain)/F₁.',
    'An obstacle h metres above the line has the Fresnel–Kirchhoff parameter v = h√(2(d₁+d₂)/(λd₁d₂)) and costs J(v) = 6.9 + 20·log10(√((v−0.1)²+1) + v − 0.1) dB for v > −0.78 (ITU-R P.526 eq. 31; J(0) ≈ 6 dB, grazing). Deygout\'s method takes the point with the largest v as the main edge, then treats the path from each antenna to the top of that edge as a new path and finds the largest-v edge there; the losses add. Following P.526 the recursion stops at three edges.',
    'Bullington\'s method replaces all obstacles by one: the intersection of the steepest ray from each antenna that grazes the terrain. It is quicker and tends to underestimate loss over several edges, while Deygout tends to overestimate it when edges are close together, so both are shown.',
  ],
  limits: [
    'Knife edges only: rounded hills, trees and building clutter add loss not modelled here. Terrain between profile points is assumed straight.',
    'No ground reflection, ducting or tropospheric scatter. For long paths beyond the radio horizon use ITU-R P.452 or P.1812.',
    'Antenna heights are above the ground at the first and last profile points.',
  ],
  references: [
    'ITU-R P.526-15, Propagation by diffraction, 2019, §4.1 (J(v)) and §4.5 (multiple edges).',
    'J. Deygout, "Multiple knife-edge diffraction of microwaves", IEEE Trans. Antennas Propag. 14(4), 1966, pp. 480–489.',
    'K. Bullington, "Radio propagation at frequencies above 30 megacycles", Proc. IRE 35(10), 1947, pp. 1122–1136.',
    'ITU-R P.530-18, Propagation data and prediction methods for terrestrial line-of-sight systems, 2021, §2.2 (clearance criteria).',
  ],
  chains: [
    { to: 'link', label: 'Use this path and diffraction loss in a link budget', map: (o) => ({ freq: o.freqMHz!, dist: Math.max(0.001, Number(o.distKm!.toFixed(3))), extra: Number(o.diffLossDb!.toFixed(2)) }) },
  ],
};
