// Tool: Yagi–Uda designer and optimiser (differential evolution over the
// moment-method solver).
import { analyse, sweep } from '../em/analyse.js';
import { validateModel } from '../em/wire.js';
import { optimiseYagi, scoreDesign, wavelength, yagiModel, YAGI_GOALS, YAGI_SEGMENTS, FB_CAP, type YagiSpec } from '../em/yagi.js';
import { num, str } from '../core/validate.js';
import { fx, linspace, metric } from './common.js';
import { emptyResult, type ToolDef, type Inputs } from './types.js';

const role = (i: number): string => (i === 0 ? 'Reflector' : i === 1 ? 'Driven' : `Director ${i - 1}`);

export function yagiSpecFromInputs(inp: Inputs): YagiSpec {
  const goal = YAGI_GOALS[str(inp, 'goal')] ?? YAGI_GOALS.balanced!;
  return {
    freqMHz: num(inp, 'freq'),
    elements: num(inp, 'elements'),
    boomMax: num(inp, 'boomMax'),
    radiusMm: num(inp, 'radius'),
    z0: num(inp, 'z0'),
    wGain: goal.wGain,
    wFb: goal.wFb,
    wSwr: goal.wSwr,
    seed: num(inp, 'seed'),
    budgetMs: num(inp, 'budget') * 1000,
    generations: 400,
  };
}

export const yagiTool: ToolDef = {
  id: 'yagi',
  title: 'Yagi–Uda designer & optimiser',
  category: 'antennas',
  problem: 'Which element lengths and spacings give the most gain, the cleanest front-to-back and a usable SWR on the boom I have?',
  technique: 'Differential evolution over element lengths and spacings, every candidate solved by the method of moments at three frequencies',
  keywords: ['yagi', 'uda', 'beam', 'director', 'reflector', 'optimiser', 'optimizer', 'differential evolution', 'front to back', 'gain', 'boom', 'antenna'],
  server: true,
  fields: [
    { kind: 'number', key: 'freq', label: 'Design frequency', unit: 'MHz', min: 30, max: 3000, step: 0.01, default: 144.3 },
    { kind: 'number', key: 'elements', label: 'Elements', help: 'Reflector, driven element and up to six directors.', min: 3, max: 8, integer: true, default: 3 },
    { kind: 'number', key: 'boomMax', label: 'Longest boom allowed', unit: 'm', help: 'Distance from reflector to last director.', min: 0.02, max: 40, step: 0.01, default: 0.9 },
    { kind: 'number', key: 'radius', label: 'Element radius', unit: 'mm', help: 'Half the tube or rod diameter. All elements share it.', min: 0.2, max: 20, step: 0.1, default: 4 },
    { kind: 'number', key: 'z0', label: 'Feed impedance to match', unit: 'Ω', help: '50 Ω for direct coax; 200 Ω for a 4:1 balun or folded dipole.', min: 10, max: 300, default: 50 },
    {
      kind: 'select',
      key: 'goal',
      label: 'Design goal',
      options: Object.entries(YAGI_GOALS).map(([value, g]) => ({ value, label: g.label })),
      default: 'balanced',
    },
    { kind: 'number', key: 'budget', label: 'Search time', unit: 's', help: 'More time, more candidates tried. Long Yagis benefit from the API, which allows minutes.', min: 1, max: 8, step: 0.5, default: 3 },
    { kind: 'number', key: 'seed', label: 'Random seed', help: 'Change it to explore a different search path.', min: 1, max: 9999, integer: true, default: 1 },
  ],
  presets: [
    { name: 'Three-element 2 m portable beam', values: { freq: 144.3, elements: 3, boomMax: 0.9, radius: 4, z0: 50, goal: 'balanced', budget: 2, seed: 1 } },
    { name: 'Four-element 6 m, maximum gain', values: { freq: 50.15, elements: 4, boomMax: 4.5, radius: 10, z0: 50, goal: 'gain', budget: 2, seed: 1 } },
    { name: 'Five-element 70 cm satellite beam, clean F/B', values: { freq: 435, elements: 5, boomMax: 0.9, radius: 3, z0: 50, goal: 'fb', budget: 2, seed: 7 } },
    { name: 'Six-element 23 cm, 200 Ω folded-dipole feed', values: { freq: 1296, elements: 6, boomMax: 0.5, radius: 1.5, z0: 200, goal: 'balanced', budget: 2, seed: 3 } },
  ],
  run(inp) {
    const r = emptyResult();
    const spec = yagiSpecFromInputs(inp);
    const lam = wavelength(spec.freqMHz);
    const f0 = spec.freqMHz * 1e6;
    const n = spec.elements;
    const opt = optimiseYagi(spec);
    const model = yagiModel(opt.lengths, opt.positions, spec.radiusMm);
    r.warnings.push(...validateModel(model, f0));
    const a = analyse(model, f0, spec.z0);
    const seedEval = scoreDesign(spec, opt.seedLengths, opt.seedPositions);
    const boom = opt.positions[n - 1]!;
    const freqs = linspace(f0 * 0.96, f0 * 1.04, 11);
    const sw = sweep(model, freqs, spec.z0);

    r.metrics.push(
      metric('Gain (forward)', opt.gainDbi, 'dBi', `${fx(opt.gainDbi - 2.15, 2)} dBd`),
      metric('Front-to-back', Math.min(opt.fb, 60), 'dB', 'forward vs worst in the rear 120°'),
      metric(`Worst SWR on ${spec.z0} Ω`, opt.swr, '', `over ±1.5 %; ${fx(a.swr, 2)} at the centre`),
      metric('Feed impedance', `${fx(a.zin.re, 1)} ${a.zin.im < 0 ? '−' : '+'} j${fx(Math.abs(a.zin.im), 1)}`, 'Ω'),
      metric('Boom length', boom, 'm', `${fx(boom / lam, 3)} λ of ${fx(spec.boomMax, 2)} m allowed`, 3),
      metric('Designs evaluated', String(opt.evaluations), '', `${opt.generations} generations in ${fx(opt.ms / 1000, 1)} s`),
    );
    r.steps.push(
      `λ = c / f = ${fx(lam, 4)} m at ${fx(spec.freqMHz, 3)} MHz. Search box: element lengths 0.38–0.56 λ (${fx(0.38 * lam, 3)}–${fx(0.56 * lam, 3)} m), spacings 0.08–0.40 λ, total boom ≤ ${fx(spec.boomMax, 3)} m (${fx(spec.boomMax / lam, 3)} λ).`,
      `Started from a textbook design (reflector ${fx(opt.seedLengths[0]! / lam, 3)} λ, driven ${fx(opt.seedLengths[1]! / lam, 3)} λ, directors ${fx(opt.seedLengths[2]! / lam, 3)} λ): ${fx(seedEval.gainDbi, 2)} dBi, F/B ${fx(seedEval.fb, 1)} dB, worst SWR ${fx(seedEval.swr, 2)}, score ${fx(opt.seedScore, 3)}.`,
      `Each candidate: ${n} wires × ${YAGI_SEGMENTS} segments, solved by the moment method at ${fx(spec.freqMHz * 0.985, 2)}, ${fx(spec.freqMHz, 2)} and ${fx(spec.freqMHz * 1.015, 2)} MHz; gain toward +x and the worst rear lobe from the centre solution.`,
      `Score = −${spec.wGain}·G − ${spec.wFb}·min(F/B, ${FB_CAP}) + ${spec.wSwr}·(SWR_max − 1). Final: −${spec.wGain}·${fx(opt.gainDbi, 2)} − ${spec.wFb}·${fx(Math.min(opt.fb, FB_CAP), 2)} + ${spec.wSwr}·${fx(Math.min(opt.swr, 20) - 1, 2)} = ${fx(opt.score, 3)}.`,
      `Differential evolution (rand-to-best/1/bin, F = 0.6, CR = 0.85) ran ${opt.generations} generations and ${opt.evaluations} evaluations in ${fx(opt.ms / 1000, 2)} s (${opt.stoppedBy === 'budget' ? 'stopped by the time budget' : 'generation limit reached'}); score went from ${fx(opt.seedScore, 3)} to ${fx(opt.score, 3)}.`,
      `Full analysis of the winner: Z_in = ${fx(a.zin.re, 2)} ${a.zin.im < 0 ? '−' : '+'} j${fx(Math.abs(a.zin.im), 2)} Ω, peak gain ${fx(a.peakDbi, 2)} dBi toward φ = ${fx(a.peakPhi, 0)}°, rear-cone F/B ${fx(Math.min(a.frontToBack, 60), 1)} dB.`,
    );

    const hist = opt.history;
    r.charts.push(
      {
        kind: 'xy',
        title: 'Search progress (best score per generation, lower is better)',
        xLabel: 'Generation',
        yLabel: 'Score',
        series: [{ name: 'best', x: hist.map((_, i) => i), y: hist, style: 'step' }],
        hlines: [{ y: opt.seedScore, label: 'textbook start' }],
      },
      {
        kind: 'polar',
        title: 'Pattern in the plane of the elements (E-plane) and across it (H-plane)',
        floorDb: -40,
        series: [
          { name: 'E-plane', angleDeg: a.azimuthCut.angleDeg, db: a.azimuthCut.dbi.map((g) => g - a.peakDbi) },
          { name: 'H-plane', angleDeg: a.elevationCut.angleDeg, db: a.elevationCut.dbi.map((g) => g - a.peakDbi), tone: 1 },
        ],
      },
      {
        kind: 'xy',
        title: `SWR across the band (${spec.z0} Ω)`,
        xLabel: 'Frequency (MHz)',
        yLabel: 'SWR',
        yMin: 1,
        yMax: Math.min(10, Math.max(3, ...sw.map((s) => (Number.isFinite(s.swr) ? s.swr : 10)))),
        series: [{ name: 'SWR', x: sw.map((s) => s.f / 1e6), y: sw.map((s) => Math.min(s.swr, 10)) }],
        hlines: [{ y: 1.5, label: '1.5:1' }, { y: 2, label: '2:1' }],
        markers: [{ x: spec.freqMHz * 0.985, label: '−1.5 %' }, { x: spec.freqMHz * 1.015, label: '+1.5 %' }],
      },
      {
        kind: 'xy',
        title: 'Element layout (top view, metres)',
        xLabel: 'x along the boom (m)',
        yLabel: 'y (m)',
        equalAspect: true,
        series: [
          { name: 'boom', x: [0, boom], y: [0, 0], style: 'dash', tone: 3 },
          ...opt.lengths.map((L, i) => ({ name: role(i), x: [opt.positions[i]!, opt.positions[i]!], y: [-L / 2, L / 2], tone: i === 1 ? 1 : i === 0 ? 2 : 0 })),
        ],
      },
    );
    r.tables.push({
      title: 'Elements (cut lengths are tip to tip for the chosen radius)',
      columns: ['Element', 'Length (m)', 'Length (λ)', 'Position (m)', 'Position (λ)', 'Gap to previous (λ)'],
      rows: opt.lengths.map((L, i) => [
        role(i),
        fx(L, 4),
        fx(L / lam, 4),
        fx(opt.positions[i]!, 4),
        fx(opt.positions[i]! / lam, 4),
        i === 0 ? '—' : fx((opt.positions[i]! - opt.positions[i - 1]!) / lam, 4),
      ]),
    });
    r.tables.push({
      title: 'Impedance sweep',
      columns: ['MHz', 'R (Ω)', 'X (Ω)', 'SWR'],
      rows: sw.map((s) => [fx(s.f / 1e6, 3), fx(s.re, 1), fx(s.im, 1), fx(s.swr, 2)]),
    });

    if (opt.generations < 10)
      r.warnings.push(`Only ${opt.generations} generations fitted in the time budget: the result is close to the textbook start. Give it more time, fewer elements, or use the API with a longer budget.`);
    if (opt.swr > 2) r.warnings.push(`Worst SWR ${fx(opt.swr, 2)} on ${spec.z0} Ω: plan a gamma or hairpin match (see the matching-network tool) or try the "balanced" goal.`);
    if (Math.abs(a.peakPhi) > 5 && Math.abs(a.peakPhi - 360) > 5) r.warnings.push('The main beam does not point along the boom toward the directors; treat this design with suspicion.');
    r.warnings.push('Elements are modelled as isolated lossless tubes in free space: boom-to-element mounting changes the cut lengths (apply your boom correction), and real conductors lose a few tenths of a dB.');

    const out: Record<string, number> = {
      freqMHz: spec.freqMHz,
      zRe: a.zin.re,
      zIm: a.zin.im,
      gainDbi: opt.gainDbi,
      fb: opt.fb,
      swr: opt.swr,
      boom,
      n,
      radiusMm: spec.radiusMm,
    };
    opt.lengths.forEach((L, i) => (out[`L${i + 1}`] = L));
    opt.positions.forEach((x, i) => (out[`X${i + 1}`] = x));
    r.outputs = out;
    r.data = {
      spec,
      lengths: opt.lengths,
      positions: opt.positions,
      zin: a.zin,
      gainDbi: opt.gainDbi,
      frontToBack: opt.fb,
      worstSwr: opt.swr,
      score: opt.score,
      seed: { lengths: opt.seedLengths, positions: opt.seedPositions, score: opt.seedScore },
      history: opt.history,
      evaluations: opt.evaluations,
      sweep: sw,
      eplane: a.azimuthCut,
      hplane: a.elevationCut,
    };
    r.pattern = a.pattern;
    return r;
  },
  method: [
    'The antenna is a row of parallel straight tubes in free space: the reflector at x = 0, the driven element next, then the directors toward +x, all centred on the boom and parallel to y. Each tube is cut into 12 segments (an even number, so the 1 V feed gap of the driven element sits exactly at its centre) and solved with the same thin-wire moment-method engine as the wire-antenna tool.',
    'The search variables are the half-length of every element (0.19–0.28 λ, i.e. full lengths 0.38–0.56 λ) and every gap (0.08–0.40 λ). If a candidate\'s gaps add up to more than the allowed boom, they are squeezed toward 0.08 λ in proportion, s ← 0.08 λ + (s − 0.08 λ)·t, so every candidate the optimiser sees is buildable and the boom limit is met by construction.',
    'Each candidate is scored as S = −w_G·G − w_FB·min(F/B, 30 dB) + w_SWR·(SWR_max − 1), where G is the gain toward the director end at the centre frequency, F/B compares it with the worst lobe in the rear 120°, and SWR_max is the worst of the three SWRs at f × 0.985, f and f × 1.015 against your feed impedance. The goal setting picks the weights. F/B is capped at 30 dB because deeper nulls are narrow and do not survive construction tolerances.',
    'Differential evolution (DE/rand-to-best/1/bin) keeps a small population of designs. Each trial mixes a design with the current best and the difference of two random others, then replaces its parent only if it scores better. The textbook design (reflector ≈ 0.50 λ, driven ≈ 0.47 λ, directors ≈ 0.43–0.44 λ, gaps 0.15–0.25 λ) is a member of the first generation, so the answer is never worse than that starting point.',
  ],
  limits: [
    'Each candidate costs three full moment-method solves. In a few browser seconds a 3–4 element beam gets a few hundred evaluations; 6–8 elements get only a handful of generations, so their result stays near the textbook start. The API runs the same optimiser with a budget of minutes.',
    'The search stops on a wall-clock budget, so on a different machine a run may complete a different number of generations. The same seed and the same generation count give identical answers.',
    'Elements are isolated, insulated-from-boom, lossless round conductors of one radius in free space. Metal booms, element taper, mounting hardware and height above ground are not modelled; apply a boom correction before cutting.',
    'The feed is an ideal gap at the centre of the driven element; gamma, hairpin or folded-dipole matching sections are not part of the model (use the matching tool for the network).',
  ],
  references: [
    'E. A. Jones, W. T. Joines, "Design of Yagi-Uda antennas using genetic algorithms", IEEE Trans. Antennas Propag. 45(9), 1997, pp. 1386–1392.',
    'R. Storn, K. Price, "Differential Evolution – A Simple and Efficient Heuristic for Global Optimization over Continuous Spaces", J. Global Optimization 11, 1997, pp. 341–359.',
    'C. A. Balanis, Antenna Theory: Analysis and Design, 4th ed., Wiley 2016, §10.3 (Yagi–Uda array of linear elements).',
    'P. P. Viezbicke, "Yagi Antenna Design", NBS Technical Note 688, US National Bureau of Standards, 1976.',
  ],
  chains: [
    { to: 'lmatch', label: 'Match this feed impedance to the cable', map: (o) => ({ freq: o.freqMHz!, zr: Number(o.zRe!.toFixed(2)), zx: Number(o.zIm!.toFixed(2)) }) },
    { to: 'link', label: 'Use this gain in a link budget', map: (o) => ({ freq: o.freqMHz!, gtx: Number(o.gainDbi!.toFixed(2)) }) },
    {
      to: 'wire',
      label: 'Open the design in the wire-antenna solver',
      map: (o) => {
        const n = Math.round(o.n ?? 0);
        const r = Number((o.radiusMm ?? 1).toFixed(2));
        const wires: number[][] = [];
        for (let i = 1; i <= n; i++) {
          const L = o[`L${i}`] ?? 0;
          const X = Number((o[`X${i}`] ?? 0).toFixed(4));
          const h = Number((L / 2).toFixed(4));
          wires.push([X, -h, 0, X, h, 0, r, YAGI_SEGMENTS]);
        }
        return { freq: o.freqMHz!, wires, feedWire: 2, feedAt: 0.5, ground: 'free', z0: 50 };
      },
    },
  ],
};
