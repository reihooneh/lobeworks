// Input validation shared by the forms, the share-URL decoder and the API.
// Everything a tool receives has passed through `validateInputs`, so tools can
// trust ranges and never see NaN, strings where numbers belong, or huge tables.
import type { Field, Inputs, InputValue } from '../tools/types.js';

export class ValidationError extends Error {
  constructor(public readonly problems: string[]) {
    super(problems.join('; '));
    this.name = 'ValidationError';
  }
}

const toNumber = (v: unknown): number => {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '' && v.length < 40) return Number(v);
  return NaN;
};

/**
 * Validate raw values against field declarations.
 * - mode 'strict' (API): any bad value is an error.
 * - mode 'lenient' (shared URLs): bad or missing values fall back to defaults,
 *   and the reasons are returned so the UI can say what it ignored.
 */
export function validateInputs(fields: Field[], raw: Record<string, unknown>, mode: 'strict' | 'lenient' = 'strict'): { values: Inputs; problems: string[] } {
  const values: Inputs = {};
  const problems: string[] = [];
  for (const f of fields) {
    const v = raw[f.key];
    if (v === undefined) {
      values[f.key] = clone(f.default);
      continue;
    }
    const res = check(f, v);
    if (typeof res === 'string') {
      problems.push(`${f.label}: ${res}`);
      values[f.key] = clone(f.default);
    } else values[f.key] = res.value;
  }
  for (const k of Object.keys(raw)) {
    if (!fields.some((f) => f.key === k)) problems.push(`unknown input "${String(k).slice(0, 30)}"`);
  }
  if (mode === 'strict' && problems.length) throw new ValidationError(problems);
  return { values, problems };
}

function clone(v: InputValue): InputValue {
  return Array.isArray(v) ? v.map((r) => r.slice()) : v;
}

function check(f: Field, v: unknown): { value: InputValue } | string {
  if (f.kind === 'number') {
    const n = toNumber(v);
    if (!Number.isFinite(n)) return 'not a number';
    if (n < f.min || n > f.max) return `must be between ${f.min} and ${f.max}`;
    if (f.integer && !Number.isInteger(n)) return 'must be a whole number';
    return { value: n };
  }
  if (f.kind === 'select') {
    if (typeof v !== 'string' || !f.options.some((o) => o.value === v)) return 'not one of the choices';
    return { value: v };
  }
  if (!Array.isArray(v)) return 'must be a table';
  if (v.length < f.minRows || v.length > f.maxRows) return `needs ${f.minRows}–${f.maxRows} rows`;
  const rows: number[][] = [];
  for (let r = 0; r < v.length; r++) {
    const row = v[r];
    if (!Array.isArray(row) || row.length !== f.columns.length) return `row ${r + 1} has the wrong number of columns`;
    const out: number[] = [];
    for (let ci = 0; ci < f.columns.length; ci++) {
      const col = f.columns[ci]!;
      const n = toNumber(row[ci]);
      if (!Number.isFinite(n)) return `row ${r + 1}, ${col.label}: not a number`;
      if (n < col.min || n > col.max) return `row ${r + 1}, ${col.label}: must be between ${col.min} and ${col.max}`;
      if (col.integer && !Number.isInteger(n)) return `row ${r + 1}, ${col.label}: must be a whole number`;
      out.push(n);
    }
    rows.push(out);
  }
  return { value: rows };
}

export const num = (inp: Inputs, k: string): number => inp[k] as number;
export const str = (inp: Inputs, k: string): string => inp[k] as string;
export const tab = (inp: Inputs, k: string): number[][] => inp[k] as number[][];
