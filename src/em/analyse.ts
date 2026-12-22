// Higher-level antenna analysis on top of the moment-method solver, shared by
// the wire-antenna tool, the Yagi optimiser and the API.
import { gamma, vswr, c } from '../core/complex.js';
import type { Pattern3D } from '../tools/types.js';
import { gainDbi, patternGrid, solve, type Solution, type WireModel } from './wire.js';

export interface Analysis {
  sol: Solution;
  zin: { re: number; im: number };
  swr: number;
  peakDbi: number;
  peakTheta: number;
  peakPhi: number;
  /** Gain toward the peak minus the worst gain in the rear hemisphere (dB). */
  frontToBack: number;
  azimuthCut: { angleDeg: number[]; dbi: number[] };
  elevationCut: { angleDeg: number[]; dbi: number[] };
  pattern: Pattern3D;
}

export function analyse(model: WireModel, freqHz: number, z0 = 50, gridTheta = 37, gridPhi = 73): Analysis {
  const sol = solve(model, freqHz);
  const grid = patternGrid(sol, gridTheta, gridPhi);
  // Refine the peak with a finer search around the coarse maximum.
  let peak = grid.peak;
  let pt = grid.at.theta;
  let pp = grid.at.phi;
  for (let dt = -5; dt <= 5; dt += 1) for (let dp = -5; dp <= 5; dp += 1) {
    const t = Math.min(180, Math.max(0, grid.at.theta + dt));
    const p = grid.at.phi + dp;
    const g = gainDbi(sol, t, p);
    if (g > peak) {
      peak = g;
      pt = t;
      pp = p;
    }
  }
  // Rear: worst (largest) gain in the 120° cone opposite the main beam in azimuth.
  let rear = -300;
  const elev = sol.ground ? pt : 90;
  for (let d = 120; d <= 240; d += 5) rear = Math.max(rear, gainDbi(sol, elev, pp + d));
  const azimuthCut = { angleDeg: [] as number[], dbi: [] as number[] };
  for (let a = 0; a <= 360; a += 3) {
    azimuthCut.angleDeg.push(a);
    azimuthCut.dbi.push(gainDbi(sol, sol.ground ? pt : 90, a));
  }
  const elevationCut = { angleDeg: [] as number[], dbi: [] as number[] };
  for (let e = -180; e <= 180; e += 3) {
    // elevation angle above the horizon toward φ = pp (and behind for |e| > 90)
    const theta = 90 - (Math.abs(e) > 90 ? 180 - Math.abs(e) : Math.abs(e)) * Math.sign(e || 1);
    const phi = Math.abs(e) > 90 ? pp + 180 : pp;
    elevationCut.angleDeg.push(e);
    elevationCut.dbi.push(theta < 0 || theta > 180 ? -300 : gainDbi(sol, Math.abs(theta), phi));
  }
  const maxI = Math.max(...sol.segmentCurrent, 1e-30);
  const pattern: Pattern3D = {
    thetaDeg: grid.thetaDeg,
    phiDeg: grid.phiDeg,
    gainDbi: grid.gain,
    wires: sol.segments.map((s, i) => ({ a: s.p0, b: s.p1, current: sol.segmentCurrent[i]! / maxI })),
    ground: sol.ground,
    wavelength: sol.wavelength,
  };
  return {
    sol,
    zin: sol.zin,
    swr: vswr(gamma(c(sol.zin.re, sol.zin.im), z0)),
    peakDbi: peak,
    peakTheta: pt,
    peakPhi: ((pp % 360) + 360) % 360,
    frontToBack: peak - rear,
    azimuthCut,
    elevationCut,
    pattern,
  };
}

/** Feed-point impedance and SWR across a band (one solve per frequency). */
export function sweep(model: WireModel, freqsHz: number[], z0 = 50) {
  return freqsHz.map((f) => {
    const s = solve(model, f);
    return { f, re: s.zin.re, im: s.zin.im, swr: vswr(gamma(c(s.zin.re, s.zin.im), z0)) };
  });
}
