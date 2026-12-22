// The contract every tool implements. The web UI, the URL sharing, the export
// buttons and the API all work from these declarations, so a tool is just a
// pure function plus a description of its inputs.

export type CategoryId = 'antennas' | 'lines' | 'circuits' | 'propagation' | 'signals';

export interface Category {
  id: CategoryId;
  title: string;
  blurb: string;
  band: string; // a spectrum band name used for the category colour
}

export const CATEGORIES: Category[] = [
  { id: 'antennas', title: 'Antennas', blurb: 'Currents on wires, patterns in space', band: 'VHF' },
  { id: 'lines', title: 'Lines & matching', blurb: 'Getting power from cable to antenna', band: 'UHF' },
  { id: 'circuits', title: 'Filters & receivers', blurb: 'What the radio does with it', band: 'HF' },
  { id: 'propagation', title: 'Propagation', blurb: 'From one antenna to the other', band: 'SHF' },
  { id: 'signals', title: 'Signals', blurb: 'From decibels to bits', band: 'MF' },
];

interface FieldBase {
  key: string;
  label: string;
  help?: string;
}

export interface NumberField extends FieldBase {
  kind: 'number';
  unit?: string;
  min: number;
  max: number;
  step?: number;
  default: number;
  integer?: boolean;
}

export interface SelectField extends FieldBase {
  kind: 'select';
  options: { value: string; label: string }[];
  default: string;
}

export interface TableColumn {
  key: string;
  label: string;
  unit?: string;
  min: number;
  max: number;
  step?: number;
  integer?: boolean;
}

export interface TableField extends FieldBase {
  kind: 'table';
  columns: TableColumn[];
  minRows: number;
  maxRows: number;
  default: number[][];
}

export type Field = NumberField | SelectField | TableField;

export type InputValue = number | string | number[][];
export type Inputs = Record<string, InputValue>;

export interface Series {
  name: string;
  x: number[];
  y: number[];
  style?: 'line' | 'dash' | 'points' | 'area' | 'step';
  tone?: number; // palette index
}

export interface XYChart {
  kind: 'xy';
  title: string;
  xLabel: string;
  yLabel: string;
  xLog?: boolean;
  yLog?: boolean;
  equalAspect?: boolean;
  series: Series[];
  markers?: { x: number; label: string }[];
  hlines?: { y: number; label: string }[];
  yMin?: number;
  yMax?: number;
}

export interface PolarChart {
  kind: 'polar';
  title: string;
  /** Angles in degrees, values in dB relative to the peak (≤ 0). */
  series: { name: string; angleDeg: number[]; db: number[]; tone?: number }[];
  floorDb: number;
}

export interface SmithChart {
  kind: 'smith';
  title: string;
  z0: number;
  /** Curves and points as reflection coefficients. */
  curves: { name: string; re: number[]; im: number[]; tone?: number }[];
  points: { name: string; re: number; im: number; tone?: number }[];
}

export interface BarChart {
  kind: 'bar';
  title: string;
  yLabel: string;
  bars: { label: string; value: number; tone?: number }[];
}

export type Chart = XYChart | PolarChart | SmithChart | BarChart;

export interface Metric {
  label: string;
  value: string;
  unit?: string;
  hint?: string;
}

export interface Table {
  title: string;
  columns: string[];
  rows: (string | number)[][];
}

export interface Pattern3D {
  /** Gain in dBi on a θ×φ grid; theta from 0 (zenith) to 180, phi 0..360. */
  thetaDeg: number[];
  phiDeg: number[];
  gainDbi: number[][]; // [iTheta][iPhi]
  /** Wire segments with current magnitude (normalised 0..1). */
  wires: { a: [number, number, number]; b: [number, number, number]; current: number }[];
  ground: boolean;
  wavelength: number;
}

export interface ToolResult {
  metrics: Metric[];
  steps: string[];
  charts: Chart[];
  tables: Table[];
  warnings: string[];
  /** Named numbers other tools can take as inputs (workflow chaining). */
  outputs: Record<string, number>;
  /** Raw data offered as JSON / CSV export. */
  data: Record<string, unknown>;
  pattern?: Pattern3D;
}

export interface Chain {
  to: string;
  label: string;
  /** Build the target tool's inputs from this tool's outputs. */
  map: (out: Record<string, number>) => Inputs;
}

export interface ToolDef {
  id: string;
  title: string;
  category: CategoryId;
  problem: string; // one line: the real problem it solves
  technique: string; // the method, in a few words
  keywords: string[];
  fields: Field[];
  presets: { name: string; values: Inputs }[];
  run: (input: Inputs) => ToolResult;
  method: string[]; // paragraphs explaining the method and formulas
  limits: string[];
  references: string[];
  chains?: Chain[];
  /** True if the tool also has a server-side variant (bigger budgets). */
  server?: boolean;
}

export function emptyResult(): ToolResult {
  return { metrics: [], steps: [], charts: [], tables: [], warnings: [], outputs: {}, data: {} };
}
