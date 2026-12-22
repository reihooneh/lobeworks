// Tool: mixer spur and image finder.
//
// Enumerates every mixing product |m·f_LO ± n·f_RF| with m + n ≤ K for a
// superheterodyne tuned across an RF band, for both high-side (LO above) and
// low-side (LO below) injection. Because the LO tracks the tuned frequency
// linearly, every condition "product lands in the IF passband" is a linear
// inequality in the tuned frequency, so each spur's range is found exactly as
// an interval — no frequency sweep needed. Two kinds are found:
//  - birdies: harmonics of the LO and of the wanted signal itself land in the IF;
//  - spurious responses: an unwanted signal elsewhere in the RF band gets into
//    the IF (the image and the half-IF response are the best-known ones).
import { num, str } from '../core/validate.js';
import { fx, linspace, metric } from './common.js';
import { emptyResult, type Series, type ToolDef } from './types.js';

export type Side = 'high' | 'low';

/**
 * Typical double-balanced diode mixer spur suppression in dBc relative to the wanted 1×1 output,
 * RF at −10 dBm and LO at +7 dBm. Rows: RF harmonic n = 0…3, columns: LO harmonic m = 0…9.
 * Pattern after the classic Watkins-Johnson / Mini-Circuits tables (odd LO harmonics with n = 1 are strongest).
 */
const REJ: number[][] = [
  [NaN, 20, 25, 25, 30, 30, 35, 35, 40, 40],
  [24, 0, 35, 15, 37, 22, 38, 27, 40, 30],
  [70, 60, 65, 65, 70, 70, 72, 72, 75, 75],
  [75, 70, 75, 65, 80, 75, 80, 75, 80, 80],
];
export const rejectionDbc = (m: number, n: number): number => (n <= 3 ? REJ[n]![Math.min(m, 9)]! : Math.min(100, 85 + 5 * (n - 4)));

export interface Spur {
  kind: 'birdie' | 'response' | 'image';
  m: number;
  n: number;
  /** text form of the product, e.g. "2·LO − 2·RF" */
  product: string;
  order: number;
  rej: number;
  /** tuned-frequency range (MHz) over which it occurs */
  fFrom: number;
  fTo: number;
  /** interfering frequency at the two ends (responses), MHz: fs = a·f + b */
  a: number;
  b: number;
}

export interface SpurPlan {
  side: Side;
  spurs: Spur[];
  score: number; // 10·log10 Σ 10^(−rej/10)
  imageLo: number;
  imageHi: number;
  halfIfLo: number;
  halfIfHi: number;
}

/** Sub-interval of [F1, F2] where a·f + b ∈ [lo, hi]; null if empty. */
export function solveLinear(a: number, b: number, lo: number, hi: number, F1: number, F2: number): [number, number] | null {
  if (a === 0) return b >= lo && b <= hi ? [F1, F2] : null;
  let x1 = (lo - b) / a;
  let x2 = (hi - b) / a;
  if (x1 > x2) [x1, x2] = [x2, x1];
  const s = Math.max(F1, x1);
  const e = Math.min(F2, x2);
  return s <= e ? [s, e] : null;
}

export function findSpurs(rfLo: number, rfHi: number, ifF: number, ifBw: number, K: number, side: Side): SpurPlan {
  const sg = side === 'high' ? 1 : -1;
  const IFl = ifF - ifBw / 2;
  const IFh = ifF + ifBw / 2;
  const spurs: Spur[] = [];
  const push = (s: Spur): void => {
    // merge with an overlapping/adjacent interval of the same product
    const o = spurs.find((q) => q.kind === s.kind && q.product === s.product && q.a === s.a && q.b === s.b && q.fFrom <= s.fTo && s.fFrom <= q.fTo);
    if (o) { o.fFrom = Math.min(o.fFrom, s.fFrom); o.fTo = Math.max(o.fTo, s.fTo); } else spurs.push(s);
  };
  const lo = (m: number): string => (m === 0 ? '' : m === 1 ? 'LO' : `${m}·LO`);
  const rf = (n: number): string => (n === 1 ? 'RF' : `${n}·RF`);
  for (let m = 0; m <= K; m++) {
    for (let n = 0; n + m <= K; n++) {
      if (m + n === 0) continue;
      const order = m + n;
      // Birdies: g(f) = m·LO(f) − n·f = (m − n)·f + m·sg·IF, |g| in the IF band.
      if (!(m === 1 && n === 1)) {
        const a = m - n;
        const b = m * sg * ifF;
        const prod = n === 0 ? lo(m) : m === 0 ? rf(n) : `|${lo(m)} − ${rf(n)}|`;
        for (const [l, h] of [[IFl, IFh], [-IFh, -IFl]] as const) {
          const iv = solveLinear(a, b, l, h, rfLo, rfHi);
          if (iv) push({ kind: 'birdie', m, n, product: prod, order, rej: rejectionDbc(m, n), fFrom: iv[0], fTo: iv[1], a: 1, b: 0 });
        }
        // Sum products m·LO + n·f (both positive), only possible when small.
        if (m > 0 && n > 0) {
          const iv = solveLinear(m + n, m * sg * ifF, IFl, IFh, rfLo, rfHi);
          if (iv) push({ kind: 'birdie', m, n, product: `${lo(m)} + ${rf(n)}`, order, rej: rejectionDbc(m, n), fFrom: iv[0], fTo: iv[1], a: 1, b: 0 });
        }
      }
      if (n === 0) continue;
      // Responses: an interferer fs in [rfLo, rfHi] with n·fs = s_m·m·LO + s_i·IF'.
      const branches: [number, number, string][] = m === 0
        ? [[0, 1, `${rf(n)} (IF feedthrough)`]]
        : [[1, -1, `${lo(m)} − ${rf(n)}`], [1, 1, `${rf(n)} − ${lo(m)}`], [-1, 1, `${lo(m)} + ${rf(n)}`]];
      for (const [sm, si, label] of branches) {
        // fs centre = (sm·m·(f + sg·IF) + si·IF)/n = a·f + b
        const a = (sm * m) / n;
        const b = (sm * m * sg * ifF + si * ifF) / n;
        if (m === 1 && n === 1 && Math.abs(a - 1) < 1e-12 && Math.abs(b) < 1e-9) continue; // the wanted signal
        const d = ifBw / (2 * n);
        const iv = solveLinear(a, b, rfLo - d, rfHi + d, rfLo, rfHi);
        if (!iv) continue;
        const isImage = m === 1 && n === 1 && sm === 1;
        push({ kind: isImage ? 'image' : 'response', m, n, product: label, order, rej: isImage ? 0 : rejectionDbc(m, n), fFrom: iv[0], fTo: iv[1], a, b });
      }
    }
  }
  spurs.sort((p, q) => p.rej - q.rej || p.order - q.order);
  const tot = spurs.reduce((s, p) => s + 10 ** (-p.rej / 10), 0);
  const im = (f: number): number => f + 2 * sg * ifF;
  const hi = (f: number): number => f + (sg * ifF) / 2;
  return { side, spurs, score: tot > 0 ? 10 * Math.log10(tot) : -Infinity, imageLo: im(rfLo), imageHi: im(rfHi), halfIfLo: hi(rfLo), halfIfHi: hi(rfHi) };
}

const range = (a: number, b: number, d = 3): string => (Math.abs(b - a) < 1e-9 ? fx(a, d) : `${fx(a, d)}–${fx(b, d)}`);

export const spurTool: ToolDef = {
  id: 'spur',
  title: 'Mixer spur & image finder',
  category: 'circuits',
  problem: 'Which harmonics of the oscillator and the signal mix into my IF, and should the LO be above or below the signal?',
  technique: 'Exhaustive m×n product enumeration solved as exact intervals, weighted by typical mixer suppression',
  keywords: ['mixer', 'spur', 'spurious', 'image', 'birdie', 'half if', 'superhet', 'local oscillator', 'injection', 'frequency plan', 'if'],
  fields: [
    { kind: 'number', key: 'rfLo', label: 'RF band, lowest tuned frequency', unit: 'MHz', min: 0.01, max: 6000, step: 0.001, default: 88 },
    { kind: 'number', key: 'rfHi', label: 'RF band, highest tuned frequency', unit: 'MHz', min: 0.01, max: 6000, step: 0.001, default: 108 },
    { kind: 'number', key: 'ifF', label: 'Intermediate frequency', unit: 'MHz', min: 0.01, max: 3000, step: 0.001, default: 10.7 },
    { kind: 'number', key: 'ifBw', label: 'IF bandwidth', unit: 'MHz', min: 0.0001, max: 500, step: 0.0001, default: 0.2 },
    { kind: 'number', key: 'order', label: 'Highest order m + n', min: 2, max: 9, integer: true, default: 5 },
    {
      kind: 'select', key: 'injection', label: 'LO injection',
      options: [{ value: 'auto', label: 'Pick the cleaner side' }, { value: 'high', label: 'High side (LO above RF)' }, { value: 'low', label: 'Low side (LO below RF)' }],
      default: 'auto',
    },
  ],
  presets: [
    { name: 'FM broadcast receiver, 10.7 MHz IF', values: { rfLo: 88, rfHi: 108, ifF: 10.7, ifBw: 0.2, order: 5, injection: 'auto' } },
    { name: 'Airband 118–137 MHz, 21.4 MHz IF', values: { rfLo: 118, rfHi: 137, ifF: 21.4, ifBw: 0.015, order: 7, injection: 'auto' } },
    { name: 'HF general coverage up-conversion, 45 MHz IF', values: { rfLo: 1.8, rfHi: 30, ifF: 45, ifBw: 0.015, order: 7, injection: 'high' } },
    { name: '2 m band with a 10.7 MHz IF, low side', values: { rfLo: 144, rfHi: 148, ifF: 10.7, ifBw: 0.015, order: 9, injection: 'low' } },
    { name: '2.4 GHz Wi-Fi to 374 MHz IF', values: { rfLo: 2400, rfHi: 2483.5, ifF: 374, ifBw: 20, order: 5, injection: 'auto' } },
  ],
  run(inp) {
    const r = emptyResult();
    const rfLo = num(inp, 'rfLo');
    const rfHi = num(inp, 'rfHi');
    const ifF = num(inp, 'ifF');
    const ifBw = num(inp, 'ifBw');
    const K = num(inp, 'order');
    const inj = str(inp, 'injection');
    if (rfHi <= rfLo) throw new Error('The highest tuned frequency must be above the lowest.');
    if (ifBw >= ifF) throw new Error(`An IF bandwidth of ${fx(ifBw, 3)} MHz does not fit around a ${fx(ifF, 3)} MHz IF: make the bandwidth smaller than the IF.`);
    if (ifF + ifBw / 2 > rfLo && ifF - ifBw / 2 < rfHi) r.warnings.push('The IF lies inside the RF band: signals at the IF pass straight through the mixer. Move the IF outside the band.');
    const lowOk = rfLo > ifF;
    if (inj === 'low' && !lowOk) throw new Error(`Low-side injection needs the LO = RF − IF to stay positive, but ${fx(rfLo, 3)} − ${fx(ifF, 3)} MHz is not. Use high-side injection.`);
    const high = findSpurs(rfLo, rfHi, ifF, ifBw, K, 'high');
    const low = lowOk ? findSpurs(rfLo, rfHi, ifF, ifBw, K, 'low') : null;
    const plan = inj === 'high' ? high : inj === 'low' ? low! : !low || high.score <= low.score ? high : low;
    const other = plan === high ? low : high;
    const sg = plan.side === 'high' ? 1 : -1;
    const fMid = (rfLo + rfHi) / 2;
    const imageMid = fMid + 2 * sg * ifF;
    const imageIn = plan.spurs.some((s) => s.kind === 'image');
    const birdies = plan.spurs.filter((s) => s.kind === 'birdie');
    const resp = plan.spurs.filter((s) => s.kind !== 'birdie');
    const worst = plan.spurs[0];

    r.metrics.push(
      metric('Injection', plan.side === 'high' ? 'high side' : 'low side', '', inj === 'auto' ? 'chosen as the cleaner side' : 'as selected'),
      metric('In-band spurs', String(plan.spurs.length), '', `${birdies.length} birdies, ${resp.length} responses up to order ${K}`),
      metric('Image', `${fx(plan.imageLo, 2)}–${fx(plan.imageHi, 2)}`, 'MHz', imageIn ? 'falls inside the RF band' : 'outside the RF band'),
      metric('Half-IF response', `${fx(plan.halfIfLo, 2)}–${fx(plan.halfIfHi, 2)}`, 'MHz', '2×2 product'),
      metric('Strongest spur', worst ? `${worst.product}` : 'none', '', worst ? `${worst.rej} dBc, order ${worst.order}` : ''),
      metric('Spur score', Number.isFinite(plan.score) ? plan.score : -99, 'dB', other ? `other side ${Number.isFinite(other.score) ? fx(other.score, 1) : 'clean'} dB` : 'low side impossible', 1),
    );
    const lo1 = rfLo + sg * ifF;
    const lo2 = rfHi + sg * ifF;
    const half = plan.spurs.find((s) => s.m === 2 && s.n === 2 && s.kind === 'response');
    r.steps.push(
      `${plan.side === 'high' ? 'High' : 'Low'}-side injection: LO = RF ${sg > 0 ? '+' : '−'} IF tunes ${fx(lo1, 3)}–${fx(lo2, 3)} MHz while the receiver tunes ${fx(rfLo, 3)}–${fx(rfHi, 3)} MHz. The IF passband is ${fx(ifF - ifBw / 2, 4)}–${fx(ifF + ifBw / 2, 4)} MHz.`,
      `Enumerated every product |m·LO ± n·RF| with m + n ≤ ${K} (${((K + 1) * (K + 2)) / 2 - 1} (m, n) pairs, three sign branches each). Since LO is linear in the tuned frequency f, "product in the IF band" is a linear inequality in f, solved exactly as an interval.`,
      `Image: the (1, 1) product on the other side of the LO, at f ${sg > 0 ? '+' : '−'} 2·IF = ${fx(plan.imageLo, 3)}–${fx(plan.imageHi, 3)} MHz (${fx(imageMid, 3)} MHz at mid-band); ${imageIn ? 'it overlaps the RF band, so the front-end filter cannot remove it' : 'it is outside the RF band, so the front-end filter can reject it'}.`,
      half
        ? `Half-IF (2×2) response: 2·LO − 2·fs = IF gives fs = f ${sg > 0 ? '+' : '−'} IF/2 = f ${sg > 0 ? '+' : '−'} ${fx(ifF / 2, 3)} MHz; it lies in the band for tuned ${range(half.fFrom, half.fTo)} MHz, typically ${half.rej} dBc down.`
        : `Half-IF (2×2) response at f ${sg > 0 ? '+' : '−'} ${fx(ifF / 2, 3)} MHz falls outside the RF band${K < 4 ? ` (and order ${K} < 4 excludes it)` : ''}.`,
      birdies.length
        ? `Birdies (the wanted signal's own harmonics or LO harmonics landing in the IF): ${birdies.slice(0, 4).map((s) => `${s.product} at ${range(s.fFrom, s.fTo)} MHz`).join('; ')}${birdies.length > 4 ? `; and ${birdies.length - 4} more` : ''}.`
        : 'No birdies: no product of the LO and the wanted signal up to this order lands in the IF.',
      other
        ? `Weighted comparison, Σ 10^(−rejection/10) over all in-band spurs: high side ${Number.isFinite(high.score) ? fx(high.score, 1) : 'clean'} dB (${high.spurs.length} spurs), low side ${Number.isFinite(low!.score) ? fx(low!.score, 1) : 'clean'} dB (${low!.spurs.length} spurs).`
        : `Low-side injection is impossible here (the LO would be negative), so only high side is analysed: score ${Number.isFinite(high.score) ? fx(high.score, 1) : 'clean'} dB.`,
    );

    // --- Classic spur chart: normalised to LO
    const pathF = linspace(rfLo, rfHi, 41);
    const px = pathF.map((f) => f / (f + sg * ifF));
    const py = pathF.map((f) => ifF / (f + sg * ifF));
    const xMin = Math.max(0, Math.min(...px) - 0.3);
    const xMax = Math.max(...px) + 0.3;
    const yMax = Math.max(1, 1.6 * Math.max(...py));
    const xs = linspace(xMin, xMax, 121);
    const lines: { s: Series; order: number }[] = [];
    for (let m = 0; m <= K; m++) {
      for (let n = 0; n + m <= K; n++) {
        if (m + n === 0) continue;
        const y = xs.map((x) => Math.abs(m - n * x));
        if (Math.min(...y) <= yMax) lines.push({ order: m + n, s: { name: `|${m}·LO − ${n}·RF|`, x: xs, y, style: m === 1 && n === 1 ? 'line' : 'dash', tone: m === 1 && n === 1 ? 0 : 1 + ((m + n) % 5) } });
      }
    }
    lines.sort((p, q) => p.order - q.order);
    r.charts.push({
      kind: 'xy', title: 'Spur chart (normalised to the LO)', xLabel: 'RF / LO', yLabel: 'IF / LO', yMin: 0, yMax,
      series: [...lines.slice(0, 20).map((l) => l.s), { name: 'operating range', x: px, y: py, style: 'line', tone: 6 }],
    });
    // --- Counts by order, both sides
    const bars: { label: string; value: number; tone: number }[] = [];
    for (let k = 1; k <= K; k++) {
      bars.push({ label: `order ${k}, high`, value: high.spurs.filter((s) => s.order === k).length, tone: 0 });
      if (low) bars.push({ label: `order ${k}, low`, value: low.spurs.filter((s) => s.order === k).length, tone: 1 });
    }
    r.charts.push({ kind: 'bar', title: 'In-band spurs by order, high vs low side', yLabel: 'count', bars });
    // --- Interfering frequency versus tuned frequency
    const ser: Series[] = [
      { name: 'wanted', x: [rfLo, rfHi], y: [rfLo, rfHi], tone: 0 },
      { name: 'image', x: [rfLo, rfHi], y: [plan.imageLo, plan.imageHi], style: 'dash', tone: 1 },
    ];
    for (const s of resp.filter((q) => q.kind === 'response').slice(0, 12)) {
      ser.push({ name: `${s.product} (${s.rej} dBc)`, x: [s.fFrom, s.fTo], y: [s.a * s.fFrom + s.b, s.a * s.fTo + s.b], tone: 2 + (s.order % 5) });
    }
    if (birdies.length) ser.push({ name: 'birdies', x: birdies.map((s) => (s.fFrom + s.fTo) / 2), y: birdies.map((s) => (s.fFrom + s.fTo) / 2), style: 'points', tone: 7 });
    r.charts.push({
      kind: 'xy', title: 'Where unwanted signals get in, versus tuned frequency', xLabel: 'Tuned RF (MHz)', yLabel: 'Interfering frequency (MHz)', series: ser,
      hlines: [{ y: rfLo, label: 'band low' }, { y: rfHi, label: 'band high' }],
    });

    r.tables.push({
      title: `In-band spurs, ${plan.side}-side injection (strongest first)`,
      columns: ['Kind', 'm (LO)', 'n (RF)', 'Product', 'Tuned RF (MHz)', 'Interferer at (MHz)', 'Order', 'Typical level (dBc)'],
      rows: plan.spurs.slice(0, 80).map((s) => [
        s.kind, s.m, s.n, s.product, range(s.fFrom, s.fTo),
        s.kind === 'birdie' ? 'the wanted signal itself' : range(s.a * s.fFrom + s.b, s.a * s.fTo + s.b), s.order, s.rej === 0 ? '0 (no suppression)' : `−${s.rej}`,
      ]),
    });
    if (plan.spurs.length > 80) r.warnings.push(`${plan.spurs.length} spurs found; the table shows the 80 strongest.`);
    if (imageIn) r.warnings.push('The image falls inside the tuning range: no fixed front-end filter can remove it. Use a higher IF or a tracking preselector.');
    if (birdies.some((s) => s.rej < 40)) r.warnings.push('There are strong birdies (less than 40 dB down): expect whistles at those tuned frequencies.');
    r.warnings.push('Levels assume a typical diode double-balanced mixer with RF at −10 dBm and LO at +7 dBm. A product with RF harmonic n drops by (n − 1) dB more for every dB the RF level is lowered.');

    r.outputs = { spurCount: plan.spurs.length, imageMHz: imageMid, loMHz: fMid + sg * ifF, score: Number.isFinite(plan.score) ? plan.score : -99 };
    r.data = { side: plan.side, high: high.spurs, low: low?.spurs ?? null, image: [plan.imageLo, plan.imageHi], halfIf: [plan.halfIfLo, plan.halfIfHi] };
    return r;
  },
  method: [
    'A mixer driven hard by its LO behaves like a switch, so its output contains every product m·f_LO ± n·f_RF. Only m = n = 1 is wanted. With the LO set to f_LO = f ± f_IF for tuned frequency f, the tool checks every (m, n) with m + n ≤ K and every sign branch.',
    'Birdies: the wanted signal (or the LO alone, n = 0) produces |m·f_LO − n·f| inside the IF passband. Spurious responses: an unwanted signal f_s inside the RF band satisfies n·f_s = m·f_LO ∓ f_IF′ for some f_IF′ in the IF passband. Because f_LO is linear in f, both conditions are linear inequalities in f; each spur’s tuned range is found exactly as an interval instead of by a sweep. The (1, 1) product on the far side of the LO is the image at f ± 2f_IF; the (2, 2) product gives the half-IF response at f ± f_IF/2.',
    'Each product is weighted by a typical double-balanced mixer suppression table (dBc below the wanted output; odd LO harmonics with the RF fundamental are strongest, higher RF harmonics are much weaker). The score 10 log Σ 10^(−rejection/10) compares high-side and low-side injection; "auto" picks the lower. An image inside the RF band counts at 0 dBc, so a plan with an in-band image is heavily penalised.',
    'The spur chart is the classic normalised plot: each product is the line IF/LO = |m − n·RF/LO|, and the operating range of the receiver is drawn over them. Wherever the operating range crosses a line, that product lands at the IF.',
  ],
  limits: [
    'Assumes an ideal front-end filter passing exactly the tuning range; signals outside it are taken as fully rejected.',
    'Suppression levels are typical values for one class of mixer at one drive level; use the data sheet table for your part.',
    'LO phase noise, LO harmonics from the synthesiser itself and second-IF spurs in double conversion are not included.',
  ],
  references: [
    'B. C. Henderson, “Predicting intermodulation suppression in double-balanced mixers,” Watkins-Johnson Tech-note 10(4), 1983.',
    'U. L. Rohde, J. Whitaker, H. Zahnd, Communications Receivers, 4th ed., McGraw-Hill 2017, ch. 2 (frequency planning, spur charts).',
    'D. M. Pozar, Microwave Engineering, 4th ed., Wiley 2012, §13.4 (mixers, image frequency).',
    'Mini-Circuits, “Understanding mixers: terms defined and measuring performance,” application note AN-00-009.',
  ],
};
