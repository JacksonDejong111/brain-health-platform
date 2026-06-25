/** Operating-characteristic math. Pure functions over (prediction, label) arrays. */

export interface Confusion {
  tp: number;
  fp: number;
  tn: number;
  fn: number;
  n: number;
  prevalence: number;
  sensitivity: number;
  specificity: number;
  ppv: number;
  npv: number;
}

const safeDiv = (a: number, b: number): number => (b === 0 ? 0 : a / b);

/** Binary confusion matrix + the operating characteristics that depend on the base rate (PPV/NPV). */
export function confusion(predPositive: boolean[], label: boolean[]): Confusion {
  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;
  for (let i = 0; i < label.length; i++) {
    const p = predPositive[i]!;
    const y = label[i]!;
    if (y && p) tp++;
    else if (y && !p) fn++;
    else if (!y && p) fp++;
    else tn++;
  }
  const n = tp + fp + tn + fn;
  return {
    tp,
    fp,
    tn,
    fn,
    n,
    prevalence: safeDiv(tp + fn, n),
    sensitivity: safeDiv(tp, tp + fn),
    specificity: safeDiv(tn, tn + fp),
    ppv: safeDiv(tp, tp + fp),
    npv: safeDiv(tn, tn + fn),
  };
}

/**
 * AUC via the Mann-Whitney U statistic = P(score(case) > score(control)), ties counted as 0.5.
 * Exact (no threshold sweep), O(n log n). A pure discrimination measure, independent of base rate.
 */
export function auc(scores: number[], label: boolean[]): number {
  const idx = scores.map((_, i) => i).sort((a, b) => scores[a]! - scores[b]!);
  // Assign mid-ranks (average rank for ties).
  const rank = new Array<number>(scores.length);
  let i = 0;
  while (i < idx.length) {
    let j = i;
    while (j + 1 < idx.length && scores[idx[j + 1]!]! === scores[idx[i]!]!) j++;
    const mid = (i + j) / 2 + 1; // ranks are 1-based
    for (let k = i; k <= j; k++) rank[idx[k]!] = mid;
    i = j + 1;
  }
  let sumRanksPos = 0;
  let nPos = 0;
  let nNeg = 0;
  for (let k = 0; k < label.length; k++) {
    if (label[k]) {
      sumRanksPos += rank[k]!;
      nPos++;
    } else {
      nNeg++;
    }
  }
  if (nPos === 0 || nNeg === 0) return 0.5;
  return (sumRanksPos - (nPos * (nPos + 1)) / 2) / (nPos * nNeg);
}

/** A handful of points along the ROC curve (for plotting), swept over the score. */
export function rocPoints(scores: number[], label: boolean[], steps = 50): { fpr: number; tpr: number }[] {
  const pts: { fpr: number; tpr: number }[] = [];
  for (let s = 0; s <= steps; s++) {
    const thr = s / steps;
    const pred = scores.map((x) => x >= thr);
    const c = confusion(pred, label);
    pts.push({ fpr: 1 - c.specificity, tpr: c.sensitivity });
  }
  return pts;
}

export const round = (x: number, dp = 4): number => {
  const f = 10 ** dp;
  return Math.round(x * f) / f;
};
