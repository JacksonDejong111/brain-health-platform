/**
 * Small dependency-free stats for the NACC analysis runners (incremental validity, conversion prediction):
 * rank-based AUC (Mann-Whitney), matrix inverse, and logistic regression via Newton-Raphson (IRLS).
 * Shared so the runners don't each carry a copy. Not a general-purpose library — just what the CLIs need.
 */

export const round = (x: number, dp = 3): number => Math.round(x * 10 ** dp) / 10 ** dp;
export const sigmoid = (z: number): number => 1 / (1 + Math.exp(-z));

/** Rank-based AUC (Mann-Whitney), average ranks for ties. `preds` aligned with binary labels `y` (0/1). */
export function auc(preds: number[], y: number[]): number {
  const idx = preds.map((p, i) => [p, i] as [number, number]).sort((a, b) => a[0] - b[0]);
  const ranks = new Array<number>(preds.length);
  let i = 0;
  while (i < idx.length) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1]![0] === idx[i]![0]) j++;
    const avg = (i + j) / 2 + 1; // 1-based average rank across the tie group
    for (let k = i; k <= j; k++) ranks[idx[k]![1]] = avg;
    i = j + 1;
  }
  let sumPos = 0, nPos = 0, nNeg = 0;
  for (let k = 0; k < y.length; k++) { if (y[k] === 1) { sumPos += ranks[k]!; nPos++; } else nNeg++; }
  if (nPos === 0 || nNeg === 0) return 0.5;
  return (sumPos - (nPos * (nPos + 1)) / 2) / (nPos * nNeg);
}

/** Invert a small square matrix (Gauss-Jordan). Returns null if singular. */
export function invert(m: number[][]): number[][] | null {
  const n = m.length;
  const a = m.map((r, i) => [...r, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(a[r]![c]!) > Math.abs(a[piv]![c]!)) piv = r;
    if (Math.abs(a[piv]![c]!) < 1e-12) return null;
    [a[c], a[piv]] = [a[piv]!, a[c]!];
    const d = a[c]![c]!;
    for (let j = 0; j < 2 * n; j++) a[c]![j]! /= d;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = a[r]![c]!;
      for (let j = 0; j < 2 * n; j++) a[r]![j]! -= f * a[c]![j]!;
    }
  }
  return a.map((r) => r.slice(n));
}

/** Logistic regression via Newton-Raphson (IRLS) with a tiny ridge for stability. X includes an intercept
 *  column. Returns coefficients, per-coefficient SE (from the inverse Fisher information), and log-likelihood. */
export function fitLogistic(X: number[][], y: number[], ridge = 1e-6, maxIter = 50): { beta: number[]; se: number[]; loglik: number } {
  const n = X.length, k = X[0]!.length;
  const beta = new Array<number>(k).fill(0);
  for (let iter = 0; iter < maxIter; iter++) {
    const XtWX = Array.from({ length: k }, () => new Array<number>(k).fill(0));
    const XtR = new Array<number>(k).fill(0);
    for (let i = 0; i < n; i++) {
      const xi = X[i]!;
      let z = 0;
      for (let j = 0; j < k; j++) z += beta[j]! * xi[j]!;
      const p = sigmoid(z);
      const w = Math.max(p * (1 - p), 1e-9);
      const r = y[i]! - p;
      for (let a = 0; a < k; a++) {
        XtR[a]! += xi[a]! * r;
        for (let b = 0; b < k; b++) XtWX[a]![b]! += xi[a]! * w * xi[b]!;
      }
    }
    for (let a = 0; a < k; a++) XtWX[a]![a]! += ridge;
    const inv = invert(XtWX);
    if (!inv) break;
    const step = new Array<number>(k).fill(0);
    for (let a = 0; a < k; a++) for (let b = 0; b < k; b++) step[a]! += inv[a]![b]! * XtR[b]!;
    let maxStep = 0;
    for (let a = 0; a < k; a++) { beta[a]! += step[a]!; maxStep = Math.max(maxStep, Math.abs(step[a]!)); }
    if (maxStep < 1e-8) break;
  }
  let loglik = 0;
  const XtWX = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  for (let i = 0; i < n; i++) {
    const xi = X[i]!;
    let z = 0;
    for (let j = 0; j < k; j++) z += beta[j]! * xi[j]!;
    const p = Math.min(Math.max(sigmoid(z), 1e-12), 1 - 1e-12);
    loglik += y[i]! === 1 ? Math.log(p) : Math.log(1 - p);
    const w = Math.max(p * (1 - p), 1e-9);
    for (let a = 0; a < k; a++) for (let b = 0; b < k; b++) XtWX[a]![b]! += xi[a]! * w * xi[b]!;
  }
  for (let a = 0; a < k; a++) XtWX[a]![a]! += ridge;
  const cov = invert(XtWX);
  const se = cov ? cov.map((r, a) => Math.sqrt(Math.max(r[a]!, 0))) : new Array<number>(k).fill(NaN);
  return { beta, se, loglik };
}

/** Predicted probability from a fitted logistic model for a design row (including the intercept column). */
export function predictLogistic(beta: number[], xi: number[]): number {
  let z = 0;
  for (let j = 0; j < beta.length; j++) z += beta[j]! * xi[j]!;
  return sigmoid(z);
}
