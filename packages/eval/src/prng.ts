/**
 * Deterministic, seedable PRNG. The evaluation cohort is synthetic; we seed it so every
 * run of the report is byte-for-byte reproducible (a reviewer can re-run and get the same
 * numbers). mulberry32 — small, fast, good enough for Monte-Carlo face validity, NOT for
 * cryptography.
 */
export class Prng {
  private state: number;

  constructor(seed: number) {
    // Force to uint32; avoid a zero state.
    this.state = (seed >>> 0) || 0x9e3779b9;
  }

  /** Uniform in [0, 1). */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Bernoulli draw: true with probability p. */
  bernoulli(p: number): boolean {
    return this.next() < p;
  }

  /** Standard normal via Box-Muller. */
  normal(): number {
    let u = 0;
    let v = 0;
    while (u === 0) u = this.next();
    while (v === 0) v = this.next();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  /** Pick a key from a weighted distribution (weights need not sum to 1). */
  pick<T extends string>(weights: Record<T, number>): T {
    const entries = Object.entries(weights) as [T, number][];
    const total = entries.reduce((acc, [, w]) => acc + w, 0);
    let r = this.next() * total;
    for (const [k, w] of entries) {
      r -= w;
      if (r <= 0) return k;
    }
    return entries[entries.length - 1]![0];
  }
}

export const clamp01 = (x: number): number => Math.max(0, Math.min(1, x));
