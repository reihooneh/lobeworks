// CSV, JSON and PNG downloads, built entirely in the browser.
import type { ToolResult, Inputs } from '../tools/types.js';

export function download(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

const csvCell = (v: unknown) => {
  let s = String(v ?? '');
  // Defuse spreadsheet formula injection.
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d/.test(s)) s = "'" + s;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function toCsv(result: ToolResult): string {
  const rows: unknown[][] = [['section', 'name', 'x', 'y']];
  for (const m of result.metrics) rows.push(['metric', m.label, m.value, m.unit ?? '']);
  for (const [k, v] of Object.entries(result.outputs)) rows.push(['output', k, v, '']);
  for (const c of result.charts) {
    if (c.kind === 'xy') for (const se of c.series) se.x.forEach((x, i) => rows.push([c.title, se.name, x, se.y[i]]));
    if (c.kind === 'polar') for (const se of c.series) se.angleDeg.forEach((a, i) => rows.push([c.title, se.name, a, se.db[i]]));
    if (c.kind === 'bar') for (const b of c.bars) rows.push([c.title, b.label, '', b.value]);
    if (c.kind === 'smith') for (const p of c.points) rows.push([c.title, p.name, p.re, p.im]);
  }
  for (const t of result.tables) {
    rows.push([t.title, ...t.columns]);
    for (const r of t.rows) rows.push([t.title, ...r]);
  }
  return rows.map((r) => r.map(csvCell).join(',')).join('\n');
}

export function toJson(toolId: string, inputs: Inputs, result: ToolResult): string {
  return JSON.stringify({ tool: toolId, generator: 'Lobeworks', inputs, metrics: result.metrics, outputs: result.outputs, data: result.data, warnings: result.warnings }, null, 2);
}

export async function svgToPng(svg: SVGSVGElement, name: string) {
  const xml = new XMLSerializer().serializeToString(svg);
  const url = URL.createObjectURL(new Blob([xml], { type: 'image/svg+xml' }));
  const img = new Image();
  await new Promise<void>((res, rej) => {
    img.onload = () => res();
    img.onerror = () => rej(new Error('could not render the chart'));
    img.src = url;
  });
  const scale = 2;
  const w = Number(svg.getAttribute('width'));
  const hgt = Number(svg.getAttribute('height'));
  const canvas = document.createElement('canvas');
  canvas.width = w * scale;
  canvas.height = hgt * scale;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(scale, scale);
  ctx.drawImage(img, 0, 0, w, hgt);
  URL.revokeObjectURL(url);
  canvas.toBlob((b) => b && download(name, b), 'image/png');
}

export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'chart';
