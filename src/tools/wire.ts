// Tool: wire antenna solver (method of moments).
import { analyse, sweep } from '../em/analyse.js';
import { C0, validateModel, type WireModel } from '../em/wire.js';
import { num, str, tab } from '../core/validate.js';
import { fx, linspace, metric } from './common.js';
import { emptyResult, type ToolDef, type Inputs } from './types.js';

export const WIRE_COLUMNS = [
  { key: 'x1', label: 'x₁', unit: 'm', min: -200, max: 200, step: 0.001 },
  { key: 'y1', label: 'y₁', unit: 'm', min: -200, max: 200, step: 0.001 },
  { key: 'z1', label: 'z₁', unit: 'm', min: -200, max: 200, step: 0.001 },
  { key: 'x2', label: 'x₂', unit: 'm', min: -200, max: 200, step: 0.001 },
  { key: 'y2', label: 'y₂', unit: 'm', min: -200, max: 200, step: 0.001 },
  { key: 'z2', label: 'z₂', unit: 'm', min: -200, max: 200, step: 0.001 },
  { key: 'r', label: 'radius', unit: 'mm', min: 0.01, max: 100, step: 0.01 },
  { key: 'seg', label: 'segments', min: 1, max: 99, integer: true },
];

export function modelFromInputs(inp: Inputs): WireModel {
  const rows = tab(inp, 'wires');
  return {
    wires: rows.map((r) => ({ a: [r[0]!, r[1]!, r[2]!], b: [r[3]!, r[4]!, r[5]!], radius: r[6]! / 1000, segments: r[7]! })),
    ground: str(inp, 'ground') === 'pec',
    feed: { wire: num(inp, 'feedWire') - 1, at: num(inp, 'feedAt') },
  };
}

const dipole = (fMHz: number, shorten = 0.96): number[][] => {
  const h = (C0 / (fMHz * 1e6)) * 0.25 * shorten;
  return [[0, 0, -h, 0, 0, h, 1.5, 21]].map((r) => r.map((v) => Number(v.toFixed(4))));
};

export const wireTool: ToolDef = {
  id: 'wire',
  title: 'Wire antenna solver',
  category: 'antennas',
  problem: 'What will this antenna I can build from wire actually do?',
  technique: 'Method of moments (thin-wire EFIE), LU solve, far-field integration',
  keywords: ['nec', 'dipole', 'monopole', 'impedance', 'pattern', 'gain', 'moment method', 'inverted v', 'ground plane', 'antenna'],
  server: true,
  fields: [
    { kind: 'number', key: 'freq', label: 'Frequency', unit: 'MHz', min: 0.1, max: 6000, step: 0.01, default: 145 },
    {
      kind: 'table',
      key: 'wires',
      label: 'Wires',
      help: 'Each row is a straight wire between two points, in metres. Wires meeting at the same point are joined.',
      columns: WIRE_COLUMNS,
      minRows: 1,
      maxRows: 24,
      default: dipole(145),
    },
    {
      kind: 'select',
      key: 'ground',
      label: 'Ground',
      options: [
        { value: 'free', label: 'Free space' },
        { value: 'pec', label: 'Perfect ground at z = 0' },
      ],
      default: 'free',
    },
    { kind: 'number', key: 'feedWire', label: 'Feed on wire', min: 1, max: 24, integer: true, default: 1 },
    { kind: 'number', key: 'feedAt', label: 'Feed position along it', unit: '0–1', min: 0, max: 1, step: 0.01, default: 0.5 },
    { kind: 'number', key: 'z0', label: 'Reference impedance', unit: 'Ω', min: 1, max: 1000, default: 50 },
  ],
  presets: [
    { name: 'Half-wave dipole, 2 m band', values: { freq: 145, wires: dipole(145), ground: 'free', feedWire: 1, feedAt: 0.5, z0: 50 } },
    {
      name: 'Quarter-wave ground plane, 70 cm',
      values: {
        freq: 435,
        ground: 'free',
        feedWire: 1,
        feedAt: 0,
        z0: 50,
        wires: [
          [0, 0, 0, 0, 0, 0.164, 1, 9],
          [0, 0, 0, 0.12, 0, -0.12, 1, 7],
          [0, 0, 0, 0, 0.12, -0.12, 1, 7],
          [0, 0, 0, -0.12, 0, -0.12, 1, 7],
          [0, 0, 0, 0, -0.12, -0.12, 1, 7],
        ],
      },
    },
    {
      name: 'Inverted-V for 40 m over ground',
      values: {
        freq: 7.1,
        ground: 'pec',
        feedWire: 1,
        feedAt: 0,
        z0: 50,
        wires: [
          [0, 0, 12, 7.3, 0, 5.2, 1, 15],
          [0, 0, 12, -7.3, 0, 5.2, 1, 15],
        ],
      },
    },
    { name: 'Vertical monopole over ground, 10 m', values: { freq: 28.5, ground: 'pec', feedWire: 1, feedAt: 0, z0: 50, wires: [[0, 0, 0, 0, 0, 2.5, 6, 15]] } },
    {
      name: 'Folded dipole (junctions), 2 m',
      values: {
        freq: 145,
        ground: 'free',
        feedWire: 1,
        feedAt: 0.5,
        z0: 300,
        wires: [
          [0, -0.49, 0, 0, 0.49, 0, 1.5, 21],
          [0, -0.49, 0.03, 0, 0.49, 0.03, 1.5, 21],
          [0, -0.49, 0, 0, -0.49, 0.03, 1.5, 1],
          [0, 0.49, 0, 0, 0.49, 0.03, 1.5, 1],
        ],
      },
    },
    {
      name: 'Three-element Yagi, 2 m',
      values: {
        freq: 145,
        ground: 'free',
        feedWire: 2,
        feedAt: 0.5,
        z0: 50,
        wires: [
          [-0.4, -0.52, 0, -0.4, 0.52, 0, 3, 15],
          [0, -0.485, 0, 0, 0.485, 0, 3, 15],
          [0.42, -0.45, 0, 0.42, 0.45, 0, 3, 15],
        ],
      },
    },
  ],
  run(inp) {
    const r = emptyResult();
    const fHz = num(inp, 'freq') * 1e6;
    const z0 = num(inp, 'z0');
    const model = modelFromInputs(inp);
    const problems = validateModel(model, fHz);
    const fatal = problems.filter((p) => /zero length|does not exist|below the ground|more than 300/.test(p));
    if (fatal.length) throw new Error(fatal.join('; '));
    r.warnings.push(...problems);
    const a = analyse(model, fHz, z0);
    const lam = a.sol.wavelength;
    r.metrics.push(
      metric('Feed-point impedance', `${fx(a.zin.re, 1)} ${a.zin.im < 0 ? '−' : '+'} j${fx(Math.abs(a.zin.im), 1)}`, 'Ω'),
      metric(`SWR on ${z0} Ω`, a.swr, '', a.swr < 1.5 ? 'good match' : a.swr < 3 ? 'needs a tuner or match' : 'poor match'),
      metric('Peak gain', a.peakDbi, 'dBi', `toward θ ${fx(a.peakTheta, 0)}°, φ ${fx(a.peakPhi, 0)}°`),
      metric('Front-to-back', Math.min(a.frontToBack, 60), 'dB'),
      metric('Wavelength', lam, 'm', '', 3),
      metric('Unknowns', String(a.sol.unknowns)),
    );
    r.steps.push(
      `Wavelength λ = c / f = ${fx(C0, 0)} / ${fx(fHz, 0)} = ${fx(lam, 4)} m, so k = 2π/λ = ${fx((2 * Math.PI) / lam, 4)} rad/m.`,
      `Cut the ${model.wires.length} wire(s) into ${a.sol.segments.length} segments and placed ${a.sol.unknowns} current pulses across the nodes${model.ground ? ', including currents flowing into the ground' : ''}.`,
      `Filled the ${a.sol.unknowns}×${a.sol.unknowns} impedance matrix Z_mn = jωμ Σ d·d ψ + (1/jωε) Σ σσ ψ${model.ground ? ', adding a mirror image of every wire for the perfect ground' : ''}.`,
      `Solved Z I = V by LU decomposition with a 1 V source at the feed: I_feed = ${fx(a.sol.feedCurrent.re * 1000, 3)} ${a.sol.feedCurrent.im < 0 ? '−' : '+'} j${fx(Math.abs(a.sol.feedCurrent.im) * 1000, 3)} mA.`,
      `Z_in = V / I = ${fx(a.zin.re, 2)} ${a.zin.im < 0 ? '−' : '+'} j${fx(Math.abs(a.zin.im), 2)} Ω; Γ against ${z0} Ω gives SWR ${fx(a.swr, 2)}.`,
      `Integrated the far field of every current element: input power ½Re(V I*) = ${fx(0.5 * a.sol.feedCurrent.re * 1000, 3)} mW; peak gain 4πU/P = ${fx(a.peakDbi, 2)} dBi.`,
    );
    // Sweep ±6 % for an SWR curve (cheap: a few solves).
    const totalSeg = model.wires.reduce((s, w) => s + w.segments, 0);
    const freqs = linspace(fHz * 0.94, fHz * 1.06, totalSeg > 150 ? 7 : 13);
    const sw = sweep(model, freqs, z0);
    r.charts.push(
      { kind: 'polar', title: model.ground ? 'Azimuth pattern at the peak elevation' : 'Azimuth pattern (horizon plane)', floorDb: -30, series: [{ name: 'gain', angleDeg: a.azimuthCut.angleDeg, db: a.azimuthCut.dbi.map((g) => g - a.peakDbi) }] },
      { kind: 'polar', title: 'Elevation pattern through the peak', floorDb: -30, series: [{ name: 'gain', angleDeg: a.elevationCut.angleDeg, db: a.elevationCut.dbi.map((g) => g - a.peakDbi), tone: 1 }] },
      {
        kind: 'xy',
        title: `SWR across the band (${z0} Ω)`,
        xLabel: 'Frequency (MHz)',
        yLabel: 'SWR',
        yMin: 1,
        yMax: Math.min(10, Math.max(3, ...sw.map((s) => (Number.isFinite(s.swr) ? s.swr : 10)))),
        series: [{ name: 'SWR', x: sw.map((s) => s.f / 1e6), y: sw.map((s) => Math.min(s.swr, 10)) }],
        hlines: [{ y: 2, label: '2:1' }],
      },
      {
        kind: 'xy',
        title: 'Current along each wire',
        xLabel: 'Segment',
        yLabel: '|I| (relative)',
        series: model.wires.map((_, wi) => {
          const idx = a.sol.segments.map((s, i) => (s.wire === wi ? i : -1)).filter((i) => i >= 0);
          const max = Math.max(...a.sol.segmentCurrent, 1e-30);
          return { name: `wire ${wi + 1}`, x: idx.map((_, j) => j + 1), y: idx.map((i) => a.sol.segmentCurrent[i]! / max), tone: wi };
        }),
      },
    );
    r.tables.push({
      title: 'Impedance sweep',
      columns: ['MHz', 'R (Ω)', 'X (Ω)', 'SWR'],
      rows: sw.map((s) => [fx(s.f / 1e6, 3), fx(s.re, 1), fx(s.im, 1), fx(s.swr, 2)]),
    });
    if (a.swr > 3) r.warnings.push(`SWR ${fx(a.swr, 1)} on ${z0} Ω: use the matching-network tool to design a match.`);
    r.warnings.push('Conductors are lossless and the ground (if used) is perfect: real gain is lower, especially for verticals over real soil.');
    r.outputs = { freqMHz: fHz / 1e6, zRe: a.zin.re, zIm: a.zin.im, gainDbi: a.peakDbi, swr: a.swr };
    r.data = { zin: a.zin, swr: a.swr, peakDbi: a.peakDbi, frontToBack: a.frontToBack, sweep: sw, azimuth: a.azimuthCut, elevation: a.elevationCut };
    r.pattern = a.pattern;
    return r;
  },
  method: [
    'The wires are cut into short straight segments. The unknown is the current at every node where two segments meet (and where a wire touches a perfect ground). Each unknown is a pulse of current running from the middle of one segment to the middle of the next; continuity puts its charge on those two segments.',
    'Requiring the total tangential electric field to vanish along every pulse path (except across the 1 V feed gap) gives one equation per unknown: Z_mn = jωμ Σ d_a·d_b ψ + (1/jωε) Σ σ_a σ_b ψ, the mixed-potential electric-field integral equation in Harrington\'s classic form. ψ is the free-space Green\'s function e^{−jkR}/(4πR) averaged over a source segment with the thin-wire "reduced kernel" R = √(|r−r′|² + a²). Its 1/R part is integrated exactly with asinh and the smooth remainder by Gauss–Legendre quadrature.',
    'A perfect ground is handled by image theory: every wire gets a mirror image below z = 0 carrying the reflected current. The dense complex system is solved by LU decomposition with partial pivoting.',
    'The far field adds up the radiation of every current element (with its length taken into account by a sinc factor). Gain is 4πU/P_in, where P_in = ½Re(V I*). The tests check that integrating U over the sphere gives back P_in, which catches most mistakes in the solver.',
  ],
  limits: [
    'Thin-wire theory: segments should be at least 4× longer than the wire radius and at most λ/10 long.',
    'Conductor loss and real soil are not modelled; a vertical over real ground loses several dB compared with the perfect ground shown.',
    'Validated against textbook results: half-wave dipole (≈ 2.15 dBi, R ≈ 73 Ω in the thin limit), quarter-wave monopole (half the dipole impedance, +3 dB), and power balance within 0.1 %.',
  ],
  references: [
    'R. F. Harrington, Field Computation by Moment Methods, Macmillan 1968, ch. 4.',
    'C. A. Balanis, Antenna Theory: Analysis and Design, 4th ed., Wiley 2016, ch. 4 and 8.',
    'G. J. Burke, A. J. Poggio, Numerical Electromagnetics Code (NEC-2) Method of Moments, LLNL 1981.',
  ],
  chains: [
    { to: 'lmatch', label: 'Design a matching network for this feed impedance', map: (o) => ({ freq: o.freqMHz!, zr: Number(o.zRe!.toFixed(2)), zx: Number(o.zIm!.toFixed(2)) }) },
    { to: 'link', label: 'Use this gain in a link budget', map: (o) => ({ freq: o.freqMHz!, gtx: Number(o.gainDbi!.toFixed(2)) }) },
    { to: 'tline', label: 'Feed it through a cable', map: (o) => ({ freq: o.freqMHz!, zr: Number(o.zRe!.toFixed(2)), zx: Number(o.zIm!.toFixed(2)) }) },
  ],
};
