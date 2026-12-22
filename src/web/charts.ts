// One SVG renderer for every chart the tools declare. Colours are written as
// presentation attributes (not classes) so an exported PNG looks the same as
// the page. Text is sized in real pixels: charts are drawn at the width they
// are shown at and redrawn on resize, so labels stay readable on a phone.
import type { BarChart, Chart, PolarChart, SmithChart, XYChart } from '../tools/types.js';
import { h, s } from './dom.js';

export const TONES = ['#ff4f2e', '#2459ff', '#0f9d58', '#b14cff', '#e0a100', '#00a6b8', '#d6336c', '#5b5b5b'];
export const INK = '#111111';
const GRID = '#d9d1bd';
const MUTED = '#5c564a';
const FONT = 'Martian Mono, ui-monospace, monospace';
const FS = 10.5;

const tone = (i: number | undefined) => TONES[(i ?? 0) % TONES.length]!;
const finite = (v: number) => Number.isFinite(v);

function niceStep(span: number, target: number): number {
  const raw = span / Math.max(1, target);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const r = raw / mag;
  return (r < 1.5 ? 1 : r < 3 ? 2 : r < 7 ? 5 : 10) * mag;
}

export function fmtTick(v: number, step = 0): string {
  if (v === 0) return '0';
  const a = Math.abs(v);
  if (a >= 1e5 || a < 1e-3) {
    const e = Math.floor(Math.log10(a));
    const m = v / 10 ** e;
    const ms = Math.abs(m - 1) < 1e-9 ? '' : `${Number(m.toFixed(1))}×`;
    return `${ms}1e${e}`.replace('-', '−');
  }
  const decimals = step > 0 ? Math.max(0, Math.min(4, -Math.floor(Math.log10(step) + 1e-9))) : 2;
  return Number(v.toFixed(decimals)).toString().replace('-', '−');
}

const approxTextWidth = (t: string) => t.length * FS * 0.8;

/** Shorten a label to fit `px`, dropping a parenthesised unit first, then truncating. */
function fitLabel(t: string, px: number): string {
  if (approxTextWidth(t) <= px) return t;
  const short = t.replace(/\s*\([^)]*\)\s*$/, '');
  if (approxTextWidth(short) <= px) return short;
  const n = Math.max(3, Math.floor(px / (FS * 0.8)) - 1);
  return short.slice(0, n) + '…';
}

interface Scale {
  (v: number): number;
  ticks: number[];
  step: number;
  log: boolean;
}

function makeScale(lo: number, hi: number, a: number, b: number, log: boolean, target: number): Scale {
  if (log) {
    const l0 = Math.log10(lo);
    const l1 = Math.log10(hi);
    const f = ((v: number) => a + ((Math.log10(v) - l0) / (l1 - l0 || 1)) * (b - a)) as Scale;
    const e0 = Math.ceil(l0 - 1e-9);
    const e1 = Math.floor(l1 + 1e-9);
    const every = Math.max(1, Math.ceil((e1 - e0 + 1) / Math.max(2, target)));
    f.ticks = [];
    for (let e = e0; e <= e1; e += every) f.ticks.push(10 ** e);
    if (f.ticks.length < 2) f.ticks = [lo, hi];
    f.step = 0;
    f.log = true;
    return f;
  }
  const f = ((v: number) => a + ((v - lo) / (hi - lo || 1)) * (b - a)) as Scale;
  const step = niceStep(hi - lo, target);
  f.ticks = [];
  for (let t = Math.ceil(lo / step - 1e-9) * step; t <= hi + step * 1e-9; t += step) f.ticks.push(Math.abs(t) < step * 1e-9 ? 0 : t);
  f.step = step;
  f.log = false;
  return f;
}

function domain(values: number[], log: boolean, pad: number): [number, number] {
  const v = values.filter((x) => finite(x) && (!log || x > 0));
  if (!v.length) return log ? [1, 10] : [0, 1];
  let lo = Math.min(...v);
  let hi = Math.max(...v);
  if (lo === hi) {
    if (log) return [lo / 10, hi * 10];
    const d = Math.abs(lo) * 0.1 || 1;
    return [lo - d, hi + d];
  }
  if (!log && pad > 0) {
    const d = (hi - lo) * pad;
    lo -= d;
    hi += d;
  }
  return [lo, hi];
}

function text(x: number, y: number, t: string, anchor: 'start' | 'middle' | 'end' = 'middle', extra: Record<string, string | number> = {}) {
  return s('text', { x, y, 'font-family': FONT, 'font-size': FS, fill: MUTED, 'text-anchor': anchor, ...extra }, t);
}

let clipSeq = 0;

export function xyChart(c: XYChart, width: number): SVGSVGElement {
  const height = Math.round(Math.min(380, Math.max(230, width * 0.62)));
  const xs = c.series.flatMap((se) => se.x);
  let [x0, x1] = domain(xs, !!c.xLog, 0);
  let [y0, y1] = domain(c.series.flatMap((se) => se.y), !!c.yLog, 0.06);
  if (c.yMin !== undefined) y0 = c.yMin;
  if (c.yMax !== undefined) y1 = c.yMax;
  if (y1 <= y0) y1 = y0 + 1;
  // Left margin fits the widest y tick label.
  const probe = makeScale(y0, y1, 0, 1, !!c.yLog, 5);
  const ml = Math.max(...probe.ticks.map((t) => approxTextWidth(fmtTick(t, probe.step)))) + 22;
  const mr = 14;
  const mt = 10;
  const mb = 40;
  let pw = width - ml - mr;
  let ph = height - mt - mb;
  if (c.equalAspect && !c.xLog && !c.yLog) {
    // Same metres per pixel on both axes: widen the tighter domain.
    const sx = (x1 - x0) / pw;
    const sy = (y1 - y0) / ph;
    if (sx > sy) {
      const mid = (y0 + y1) / 2;
      y0 = mid - (sx * ph) / 2;
      y1 = mid + (sx * ph) / 2;
    } else {
      const mid = (x0 + x1) / 2;
      x0 = mid - (sy * pw) / 2;
      x1 = mid + (sy * pw) / 2;
    }
  }
  const X = makeScale(x0, x1, ml, ml + pw, !!c.xLog, Math.max(2, Math.floor(pw / 80)));
  const Y = makeScale(y0, y1, mt + ph, mt, !!c.yLog, Math.max(2, Math.floor(ph / 46)));
  const svg = s('svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': c.title, xmlns: 'http://www.w3.org/2000/svg' });
  svg.append(s('rect', { x: 0, y: 0, width, height, fill: '#ffffff' }));
  const clipId = `clip${++clipSeq}`;
  svg.append(s('defs', {}, s('clipPath', { id: clipId }, s('rect', { x: ml, y: mt, width: pw, height: ph }))));
  // Grid and ticks.
  for (const t of Y.ticks) {
    const y = Y(t);
    if (y < mt - 0.5 || y > mt + ph + 0.5) continue;
    svg.append(s('line', { x1: ml, x2: ml + pw, y1: y, y2: y, stroke: GRID, 'stroke-width': 1 }));
    svg.append(text(ml - 6, y + FS * 0.35, fmtTick(t, Y.step), 'end', { class: 'tick' }));
  }
  let lastRight = -Infinity;
  for (const t of X.ticks) {
    const x = X(t);
    if (x < ml - 0.5 || x > ml + pw + 0.5) continue;
    svg.append(s('line', { x1: x, x2: x, y1: mt, y2: mt + ph, stroke: GRID, 'stroke-width': 1 }));
    const label = fmtTick(t, X.step);
    const w = approxTextWidth(label);
    const left = Math.max(x - w / 2, 0);
    if (left < lastRight + 6 || x + w / 2 > width) continue;
    lastRight = left + w;
    svg.append(text(Math.min(Math.max(x, w / 2), width - w / 2), mt + ph + FS + 6, label, 'middle', { class: 'tick' }));
  }
  svg.append(s('rect', { x: ml, y: mt, width: pw, height: ph, fill: 'none', stroke: INK, 'stroke-width': 2 }));
  svg.append(text(ml + pw / 2, height - 6, fitLabel(c.xLabel, width - 8), 'middle', { class: 'axis-label', fill: INK }));
  // The y label sits rotated in the left gutter.
  svg.append(text(12, mt + ph / 2, fitLabel(c.yLabel, ph - 6), 'middle', { class: 'axis-label', fill: INK, transform: `rotate(-90 12 ${mt + ph / 2})` }));
  const plot = s('g', { 'clip-path': `url(#${clipId})` });
  svg.append(plot);
  for (const hl of c.hlines ?? []) {
    if (!(hl.y >= Math.min(y0, y1) && hl.y <= Math.max(y0, y1))) continue;
    plot.append(s('line', { x1: ml, x2: ml + pw, y1: Y(hl.y), y2: Y(hl.y), stroke: INK, 'stroke-dasharray': '6 4', 'stroke-width': 1.5 }));
  }
  for (const m of c.markers ?? []) {
    if (!finite(m.x)) continue;
    plot.append(s('line', { x1: X(m.x), x2: X(m.x), y1: mt, y2: mt + ph, stroke: INK, 'stroke-dasharray': '2 4', 'stroke-width': 1.5 }));
  }
  c.series.forEach((se, si) => {
    const col = tone(se.tone ?? si);
    const pts: [number, number][][] = [[]];
    for (let i = 0; i < se.x.length; i++) {
      const xv = se.x[i]!;
      const yv = se.y[i]!;
      const ok = finite(xv) && finite(yv) && (!c.xLog || xv > 0) && (!c.yLog || yv > 0);
      if (!ok) {
        if (pts[pts.length - 1]!.length) pts.push([]);
        continue;
      }
      pts[pts.length - 1]!.push([X(xv), Y(Math.min(Math.max(yv, Math.min(y0, y1) - (y1 - y0)), Math.max(y0, y1) + (y1 - y0)))]);
    }
    const style = se.style ?? 'line';
    for (const run of pts) {
      if (!run.length) continue;
      if (style === 'points') {
        for (const [px, py] of run) plot.append(s('circle', { cx: px, cy: py, r: 3.2, fill: col, stroke: INK, 'stroke-width': 1 }));
        continue;
      }
      let d = '';
      run.forEach(([px, py], i) => {
        if (style === 'step' && i > 0) d += `H${px.toFixed(1)}V${py.toFixed(1)}`;
        else d += `${i ? 'L' : 'M'}${px.toFixed(1)},${py.toFixed(1)}`;
      });
      if (style === 'area') {
        const base = Y(c.yLog ? y0 : Math.max(Math.min(0, y1), y0));
        plot.append(s('path', { d: `${d}L${run[run.length - 1]![0].toFixed(1)},${base}L${run[0]![0].toFixed(1)},${base}Z`, fill: col, 'fill-opacity': 0.22, stroke: 'none' }));
      }
      plot.append(s('path', { d, fill: 'none', stroke: col, 'stroke-width': 2.5, 'stroke-linejoin': 'round', 'stroke-linecap': 'round', ...(style === 'dash' ? { 'stroke-dasharray': '7 5' } : {}) }));
    }
  });
  return svg;
}

export function polarChart(c: PolarChart, width: number): SVGSVGElement {
  const size = Math.min(width, 420);
  const pad = 30;
  const R = size / 2 - pad;
  const cx = size / 2;
  const cy = size / 2;
  const svg = s('svg', { width: size, height: size, viewBox: `0 0 ${size} ${size}`, role: 'img', 'aria-label': c.title, xmlns: 'http://www.w3.org/2000/svg' });
  svg.append(s('rect', { x: 0, y: 0, width: size, height: size, fill: '#ffffff' }));
  const floor = c.floorDb;
  const rings = [0, -10, -20, -30].filter((d) => d > floor - 1e-9);
  for (const d of rings) {
    const r = (R * (d - floor)) / -floor;
    svg.append(s('circle', { cx, cy, r: Math.max(r, 0.5), fill: 'none', stroke: d === 0 ? INK : GRID, 'stroke-width': d === 0 ? 2 : 1 }));
    // Ring labels sit between the 0° and −30° spokes, clear of the angle labels.
    if (d !== floor && d !== 0) {
      const a = (-15 * Math.PI) / 180;
      svg.append(text(cx + (r - 4) * Math.cos(a), cy - (r - 4) * Math.sin(a) + FS * 0.35, `${d}`, 'end', { class: 'tick' }));
    }
  }
  for (let a = 0; a < 360; a += 30) {
    const t = (a * Math.PI) / 180;
    svg.append(s('line', { x1: cx, y1: cy, x2: cx + R * Math.cos(t), y2: cy - R * Math.sin(t), stroke: GRID, 'stroke-width': 1 }));
    const lx = cx + (R + 15) * Math.cos(t);
    const ly = cy - (R + 15) * Math.sin(t) + FS * 0.35;
    svg.append(text(lx, ly, `${a}°`, 'middle', { class: 'tick' }));
  }
  c.series.forEach((se, si) => {
    let d = '';
    se.angleDeg.forEach((a, i) => {
      const db = se.db[i]!;
      const r = (R * (Math.max(floor, finite(db) ? db : floor) - floor)) / -floor;
      const t = (a * Math.PI) / 180;
      d += `${i ? 'L' : 'M'}${(cx + r * Math.cos(t)).toFixed(1)},${(cy - r * Math.sin(t)).toFixed(1)}`;
    });
    const col = tone(se.tone ?? si);
    svg.append(s('path', { d: d + 'Z', fill: col, 'fill-opacity': 0.18, stroke: col, 'stroke-width': 2.5, 'stroke-linejoin': 'round' }));
  });
  return svg;
}

export function smithChart(c: SmithChart, width: number): SVGSVGElement {
  const size = Math.min(width, 420);
  const pad = 14;
  const R = size / 2 - pad;
  const cx = size / 2;
  const cy = size / 2;
  const P = (re: number, im: number): [number, number] => [cx + R * re, cy - R * im];
  const svg = s('svg', { width: size, height: size, viewBox: `0 0 ${size} ${size}`, role: 'img', 'aria-label': c.title, xmlns: 'http://www.w3.org/2000/svg' });
  svg.append(s('rect', { x: 0, y: 0, width: size, height: size, fill: '#ffffff' }));
  const clipId = `clip${++clipSeq}`;
  svg.append(s('defs', {}, s('clipPath', { id: clipId }, s('circle', { cx, cy, r: R }))));
  const grid = s('g', { 'clip-path': `url(#${clipId})` });
  svg.append(grid);
  for (const r of [0.2, 0.5, 1, 2, 5]) {
    const [x, y] = P(r / (1 + r), 0);
    grid.append(s('circle', { cx: x, cy: y, r: R / (1 + r), fill: 'none', stroke: GRID, 'stroke-width': 1 }));
  }
  for (const x of [0.2, 0.5, 1, 2, 5]) {
    for (const sg of [1, -1]) {
      const [ax, ay] = P(1, sg / x);
      grid.append(s('circle', { cx: ax, cy: ay, r: R / x, fill: 'none', stroke: GRID, 'stroke-width': 1 }));
    }
  }
  grid.append(s('line', { x1: cx - R, x2: cx + R, y1: cy, y2: cy, stroke: GRID }));
  svg.append(s('circle', { cx, cy, r: R, fill: 'none', stroke: INK, 'stroke-width': 2 }));
  for (const r of [0.2, 0.5, 1, 2]) {
    const [x] = P((r - 1) / (r + 1), 0);
    svg.append(text(x, cy + FS + 3, String(r), 'middle', { class: 'tick' }));
  }
  const plot = s('g', { 'clip-path': `url(#${clipId})` });
  svg.append(plot);
  c.curves.forEach((cu, i) => {
    let d = '';
    cu.re.forEach((re, j) => {
      const [x, y] = P(re, cu.im[j]!);
      if (finite(x) && finite(y)) d += `${d ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`;
    });
    if (d) plot.append(s('path', { d, fill: 'none', stroke: tone(cu.tone ?? i), 'stroke-width': 2.5 }));
  });
  c.points.forEach((p, i) => {
    const [x, y] = P(Math.max(-1.05, Math.min(1.05, p.re)), Math.max(-1.05, Math.min(1.05, p.im)));
    svg.append(s('circle', { cx: x, cy: y, r: 5, fill: tone(p.tone ?? i), stroke: INK, 'stroke-width': 1.5 }));
  });
  return svg;
}

export function barChart(c: BarChart, width: number): SVGSVGElement {
  const rowH = 26;
  const n = c.bars.length;
  const height = n * rowH + 34;
  const maxLabel = Math.floor((width * 0.38) / (FS * 0.8));
  const labels = c.bars.map((b) => (b.label.length > maxLabel ? b.label.slice(0, Math.max(3, maxLabel - 1)) + '…' : b.label));
  const ml = Math.min(width * 0.4, Math.max(...labels.map(approxTextWidth)) + 12);
  const valueLabels = c.bars.map((b) => fmtTick(b.value, 0.01));
  const mr = Math.max(...valueLabels.map(approxTextWidth)) + 10;
  const vals = c.bars.map((b) => (finite(b.value) ? b.value : 0));
  const lo = Math.min(0, ...vals);
  const hi = Math.max(0, ...vals);
  const negW = lo < 0 ? Math.max(...valueLabels.filter((_, i) => vals[i]! < 0).map(approxTextWidth)) + 8 : 0;
  const X = makeScale(lo, hi === lo ? lo + 1 : hi, ml + negW, width - (hi > 0 ? mr : 8), false, 4);
  const svg = s('svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': c.title, xmlns: 'http://www.w3.org/2000/svg' });
  svg.append(s('rect', { x: 0, y: 0, width, height, fill: '#ffffff' }));
  const zero = X(0);
  c.bars.forEach((b, i) => {
    const y = 6 + i * rowH;
    const v = vals[i]!;
    const x0 = Math.min(zero, X(v));
    const w = Math.max(1.5, Math.abs(X(v) - zero));
    svg.append(text(ml - 8, y + rowH / 2 + FS * 0.35 - 2, labels[i]!, 'end', { fill: INK, class: 'bar-label' }));
    svg.append(s('rect', { x: x0, y: y + 3, width: w, height: rowH - 10, fill: tone(b.tone ?? 0), stroke: INK, 'stroke-width': 1.5 }));
    const tx = v >= 0 ? X(v) + 5 : X(v) - 5;
    svg.append(text(tx, y + rowH / 2 + FS * 0.35 - 2, valueLabels[i]!, v >= 0 ? 'start' : 'end', { class: 'bar-value' }));
  });
  svg.append(s('line', { x1: zero, x2: zero, y1: 2, y2: height - 26, stroke: INK, 'stroke-width': 2 }));
  svg.append(text((ml + width - mr) / 2, height - 8, c.yLabel, 'middle', { fill: INK, class: 'axis-label' }));
  return svg;
}

export function renderSvg(c: Chart, width: number): SVGSVGElement {
  switch (c.kind) {
    case 'xy':
      return xyChart(c, width);
    case 'polar':
      return polarChart(c, width);
    case 'smith':
      return smithChart(c, width);
    case 'bar':
      return barChart(c, width);
  }
}

function legend(c: Chart): HTMLElement | null {
  const items: { name: string; tone: number; kind: 'line' | 'dash' | 'mark' }[] = [];
  if (c.kind === 'xy') {
    c.series.forEach((se, i) => items.push({ name: se.name, tone: se.tone ?? i, kind: se.style === 'dash' ? 'dash' : 'line' }));
    for (const m of c.markers ?? []) items.push({ name: `${m.label} (x = ${fmtTick(m.x, 0.01)})`, tone: -1, kind: 'mark' });
    for (const l of c.hlines ?? []) items.push({ name: `${l.label} (y = ${fmtTick(l.y, 0.01)})`, tone: -1, kind: 'dash' });
  } else if (c.kind === 'polar') {
    c.series.forEach((se, i) => items.push({ name: `${se.name} (dB below peak)`, tone: se.tone ?? i, kind: 'line' }));
  } else if (c.kind === 'smith') {
    c.curves.forEach((cu, i) => items.push({ name: cu.name, tone: cu.tone ?? i, kind: 'line' }));
    c.points.forEach((p, i) => items.push({ name: p.name, tone: p.tone ?? i, kind: 'mark' }));
  }
  if (items.length < 1 || (items.length === 1 && c.kind === 'xy' && items[0]!.kind === 'line' && c.series.length === 1)) return null;
  const ul = h('ul', { class: 'legend' });
  for (const it of items.slice(0, 24)) {
    const sw = h('span', { class: `swatch ${it.kind} tone-${it.tone < 0 ? 'ink' : it.tone % TONES.length}`, 'aria-hidden': 'true' });
    ul.append(h('li', {}, sw, it.name));
  }
  return ul;
}

/** A chart card: HTML title, the SVG at the card's width, and an HTML legend. */
export function chartCard(c: Chart, onPng?: (svg: SVGSVGElement, title: string) => void): HTMLElement {
  const body = h('div', { class: 'chart-body' });
  const card = h('figure', { class: `chart chart-${c.kind}` }, h('figcaption', {}, c.title), body);
  const lg = legend(c);
  if (lg) card.append(lg);
  if (onPng) {
    card.append(
      h('button', { class: 'chip small', type: 'button', onclick: () => {
        const svg = body.querySelector('svg');
        if (svg) onPng(svg as SVGSVGElement, c.title);
      } }, 'PNG'),
    );
  }
  let lastW = 0;
  const draw = () => {
    const w = Math.floor(body.clientWidth);
    if (w < 50 || Math.abs(w - lastW) < 4) return;
    lastW = w;
    body.replaceChildren(renderSvg(c, w));
  };
  const ro = new ResizeObserver(() => draw());
  ro.observe(body);
  requestAnimationFrame(draw);
  return card;
}
