/** Estimates with one value per scenario instance, grouped by family; families count equally. */

const LANCZOS = [
  676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012,
  9.9843695780195716e-6, 1.5056327351493116e-7,
];
function lnGamma(x: number): number {
  let a = 0.99999999999980993;
  LANCZOS.forEach((c, i) => (a += c / (x + i)));
  const t = x + 6.5;
  return 0.5 * Math.log(2 * Math.PI) + (x - 0.5) * Math.log(t) - t + Math.log(a);
}
/** Regularised incomplete beta function by Lentz's continued fraction. */
function beta(x: number, a: number, b: number): number {
  if (x <= 0 || x >= 1) return x <= 0 ? 0 : 1;
  if (x > (a + 1) / (a + b + 2)) return 1 - beta(1 - x, b, a);
  const front = Math.exp(lnGamma(a + b) - lnGamma(a) - lnGamma(b) + a * Math.log(x) + b * Math.log(1 - x)) / a,
    safe = (v: number): number => (Math.abs(v) < 1e-300 ? 1e-300 : v);
  let c = 1,
    d = 1 / safe(1 - ((a + b) * x) / (a + 1)),
    f = d;
  for (let m = 1; m < 500; m++) {
    const even = (m * (b - m) * x) / ((a + 2 * m - 1) * (a + 2 * m)),
      odd = (-(a + m) * (a + b + m) * x) / ((a + 2 * m) * (a + 2 * m + 1));
    d = 1 / safe(1 + even * d);
    c = safe(1 + even / c);
    f *= c * d;
    d = 1 / safe(1 + odd * d);
    c = safe(1 + odd / c);
    f *= c * d;
    if (Math.abs(c * d - 1) < 1e-14) break;
  }
  return front * f;
}
/** Regularised lower incomplete gamma function by its power series. */
function gamma(a: number, x: number): number {
  let term = 1 / a,
    sum = term;
  for (let n = 1; n < 10000 && term > sum * 1e-15; n++) sum += term *= x / (a + n);
  return sum * Math.exp(-x + a * Math.log(x) - lnGamma(a));
}
function solve(f: (x: number) => number, p: number): number {
  let lo = 0,
    hi = 1;
  while (f(hi) < p) hi *= 2;
  for (let i = 0; i < 200 && hi - lo > 1e-13 * hi; i++) {
    const m = (lo + hi) / 2;
    if (f(m) < p) lo = m;
    else hi = m;
  }
  return (lo + hi) / 2;
}
/** Quantile of Student's t with possibly fractional degrees of freedom. */
export function tQuantile(p: number, df: number): number {
  if (p < 0.5) return -tQuantile(1 - p, df);
  return p === 0.5 ? 0 : solve((t) => 1 - beta(df / (df + t * t), df / 2, 0.5) / 2, p);
}
export const chi2Quantile = (p: number, df: number): number => solve((x) => gamma(df / 2, x / 2), p);

export type Groups = Record<string, number[]>;
export const mean = (l: number[]): number => l.reduce((n, x) => n + x, 0) / l.length;
const spread = (l: number[]): number => {
  const m = mean(l);
  return l.reduce((n, x) => n + (x - m) ** 2, 0) / (l.length - 1);
};

export interface Estimate {
  n: number;
  families: number;
  mean: number;
  /** Null when no family has two instances, so nothing is known about the spread. */ se: number | null;
  df: number;
  low: number | null;
  high: number | null;
  /** Smallest true value found with 80% probability by a two-sided test at 5%. */ detectable: number | null;
}
const filled = (g: Groups): number[][] => Object.values(g).filter((l) => l.length);

/**
 * Mean of the family means with a 95% t interval. Its variance adds up within families and has Satterthwaite's degrees of
 * freedom. A family with a single instance borrows the pooled variance of the others.
 */
export function estimate(g: Groups): Estimate | null {
  const l = filled(g),
    F = l.length;
  if (!F) return null;
  const n = l.reduce((k, x) => k + x.length, 0),
    own = l.filter((x) => x.length > 1),
    m = mean(l.map(mean)),
    base = { n, families: F, mean: m };
  if (!own.length) return { ...base, se: null, df: 0, low: null, high: null, detectable: null };
  const free = own.reduce((k, x) => k + x.length - 1, 0),
    pooled = own.reduce((k, x) => k + spread(x) * (x.length - 1), 0) / free,
    terms = own.map((x) => ({ v: spread(x) / x.length, df: x.length - 1 }));
  if (own.length < F) terms.push({ v: pooled * (F - own.length), df: free });
  const v = terms.reduce((k, x) => k + x.v, 0),
    df = v > 0 ? v ** 2 / terms.reduce((k, x) => k + x.v ** 2 / x.df, 0) : free,
    se = Math.sqrt(v) / F,
    half = tQuantile(0.975, df) * se;
  return { ...base, se, df, low: m - half, high: m + half, detectable: detectable(se, df) };
}
export const detectable = (se: number, df: number): number => (tQuantile(0.975, df) + tQuantile(0.8, df)) * se;

/** Typical deviation within a family, with an upper 80% limit for planning a larger run. */
export function deviation(g: Groups): { sd: number; df: number; upper80: number } | null {
  const own = filled(g).filter((x) => x.length > 1);
  if (!own.length) return null;
  const s = own.map((x) => ({ v: spread(x), df: x.length - 1 })),
    v = s.reduce((k, x) => k + x.v, 0),
    df = v > 0 ? v ** 2 / s.reduce((k, x) => k + x.v ** 2 / x.df, 0) : s.reduce((k, x) => k + x.df, 0),
    sd = Math.sqrt(v / own.length);
  return { sd, df, upper80: sd * Math.sqrt(df / chi2Quantile(0.2, df)) };
}
/** Detectable difference of a planned run with equal families, for a given deviation of paired differences. */
export const planned = (sd: number, families: number, each: number): number =>
  detectable(sd / Math.sqrt(families * each), families * (each - 1));
