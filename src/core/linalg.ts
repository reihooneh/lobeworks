// Dense complex linear algebra on split real/imaginary Float64Arrays.
// Row-major: element (i, j) of an n×n matrix lives at i*n + j.

export interface CMatrix {
  n: number;
  re: Float64Array;
  im: Float64Array;
}

export function cmatrix(n: number): CMatrix {
  return { n, re: new Float64Array(n * n), im: new Float64Array(n * n) };
}

export interface CVector {
  re: Float64Array;
  im: Float64Array;
}

export const cvector = (n: number): CVector => ({ re: new Float64Array(n), im: new Float64Array(n) });

export interface LU {
  m: CMatrix; // packed L (unit diagonal, below) and U (on and above)
  piv: Int32Array;
}

/** In-place LU decomposition with partial pivoting. Throws on a singular matrix. */
export function luDecompose(a: CMatrix): LU {
  const { n, re, im } = a;
  const piv = new Int32Array(n);
  for (let k = 0; k < n; k++) {
    let p = k;
    let best = 0;
    for (let i = k; i < n; i++) {
      const v = Math.hypot(re[i * n + k]!, im[i * n + k]!);
      if (v > best) {
        best = v;
        p = i;
      }
    }
    if (best === 0 || !Number.isFinite(best)) throw new Error('singular matrix');
    piv[k] = p;
    if (p !== k) {
      for (let j = 0; j < n; j++) {
        const a1 = k * n + j;
        const a2 = p * n + j;
        let t = re[a1]!;
        re[a1] = re[a2]!;
        re[a2] = t;
        t = im[a1]!;
        im[a1] = im[a2]!;
        im[a2] = t;
      }
    }
    const pr = re[k * n + k]!;
    const pi = im[k * n + k]!;
    const d = pr * pr + pi * pi;
    const ir = pr / d;
    const ii = -pi / d;
    for (let i = k + 1; i < n; i++) {
      const ik = i * n + k;
      const xr = re[ik]! * ir - im[ik]! * ii;
      const xi = re[ik]! * ii + im[ik]! * ir;
      re[ik] = xr;
      im[ik] = xi;
      if (xr === 0 && xi === 0) continue;
      const rowI = i * n;
      const rowK = k * n;
      for (let j = k + 1; j < n; j++) {
        const kr = re[rowK + j]!;
        const ki = im[rowK + j]!;
        re[rowI + j] = re[rowI + j]! - (xr * kr - xi * ki);
        im[rowI + j] = im[rowI + j]! - (xr * ki + xi * kr);
      }
    }
  }
  return { m: a, piv };
}

/** Solve A x = b using a previous decomposition. Returns a new vector. */
export function luSolve(lu: LU, b: CVector): CVector {
  const { n, re, im } = lu.m;
  const xr = Float64Array.from(b.re);
  const xi = Float64Array.from(b.im);
  for (let k = 0; k < n; k++) {
    const p = lu.piv[k]!;
    if (p !== k) {
      let t = xr[k]!;
      xr[k] = xr[p]!;
      xr[p] = t;
      t = xi[k]!;
      xi[k] = xi[p]!;
      xi[p] = t;
    }
  }
  for (let i = 0; i < n; i++) {
    let sr = xr[i]!;
    let si = xi[i]!;
    for (let j = 0; j < i; j++) {
      const ar = re[i * n + j]!;
      const ai = im[i * n + j]!;
      sr -= ar * xr[j]! - ai * xi[j]!;
      si -= ar * xi[j]! + ai * xr[j]!;
    }
    xr[i] = sr;
    xi[i] = si;
  }
  for (let i = n - 1; i >= 0; i--) {
    let sr = xr[i]!;
    let si = xi[i]!;
    for (let j = i + 1; j < n; j++) {
      const ar = re[i * n + j]!;
      const ai = im[i * n + j]!;
      sr -= ar * xr[j]! - ai * xi[j]!;
      si -= ar * xi[j]! + ai * xr[j]!;
    }
    const dr = re[i * n + i]!;
    const di = im[i * n + i]!;
    const d = dr * dr + di * di;
    xr[i] = (sr * dr + si * di) / d;
    xi[i] = (si * dr - sr * di) / d;
  }
  return { re: xr, im: xi };
}

/** Multiply A x (A not decomposed). */
export function matVec(a: CMatrix, x: CVector): CVector {
  const { n, re, im } = a;
  const out = cvector(n);
  for (let i = 0; i < n; i++) {
    let sr = 0;
    let si = 0;
    for (let j = 0; j < n; j++) {
      const ar = re[i * n + j]!;
      const ai = im[i * n + j]!;
      sr += ar * x.re[j]! - ai * x.im[j]!;
      si += ar * x.im[j]! + ai * x.re[j]!;
    }
    out.re[i] = sr;
    out.im[i] = si;
  }
  return out;
}

/** Solve a small real linear system (Gaussian elimination, partial pivoting). */
export function solveReal(a: number[][], b: number[]): number[] {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]!]);
  for (let k = 0; k < n; k++) {
    let p = k;
    for (let i = k + 1; i < n; i++) if (Math.abs(m[i]![k]!) > Math.abs(m[p]![k]!)) p = i;
    if (Math.abs(m[p]![k]!) < 1e-300) throw new Error('singular matrix');
    [m[k], m[p]] = [m[p]!, m[k]!];
    for (let i = k + 1; i < n; i++) {
      const f = m[i]![k]! / m[k]![k]!;
      for (let j = k; j <= n; j++) m[i]![j] = m[i]![j]! - f * m[k]![j]!;
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let s = m[i]![n]!;
    for (let j = i + 1; j < n; j++) s -= m[i]![j]! * x[j]!;
    x[i] = s / m[i]![i]!;
  }
  return x;
}
