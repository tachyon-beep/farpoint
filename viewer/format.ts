/** Adding 0 after rounding avoids "-0". */
const group = (x: number, digits = 0): string =>
  (Math.round(x * 10 ** digits) / 10 ** digits + 0).toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
const NONE = '–';
type Num = number | null | undefined;
const bad = (x: Num): x is null | undefined => x === null || x === undefined || !Number.isFinite(x);

export function fmtDist(m: Num): string {
  if (bad(m) || Math.abs(m) >= 1e29) return NONE;
  const a = Math.abs(m);
  if (a < 100) return `${m.toFixed(1)} m`;
  if (a < 1e4) return `${group(m)} m`;
  if (a < 1e6) return `${group(m / 1e3, 1)} km`;
  if (a < 1e9) return `${group(m / 1e3)} km`;
  return `${group(m / 1e9, 3)} Gm`;
}
export const fmtSpeed = (v: Num): string => (bad(v) ? NONE : `${group(v, Math.abs(v) < 1000 ? 1 : 0)} m/s`);
export const fmtNum = (x: Num, digits = 0, unit = ''): string => (bad(x) ? NONE : group(x, digits) + unit);
export const fmtMass = (kg: Num): string => (bad(kg) ? NONE : kg < 1000 ? `${group(kg)} kg` : `${group(kg / 1000, 1)} t`);

const pad = (n: number): string => String(n).padStart(2, '0');
/** Clock of 24 h days: `3d 04:05:06`. */
export function fmtClock(s: Num): string {
  if (bad(s)) return NONE;
  const n = Math.floor(Math.abs(s) + 1e-6),
    d = Math.floor(n / 86400);
  return `${s < 0 ? '-' : ''}${d ? `${group(d)}d ` : ''}${pad(Math.floor(n / 3600) % 24)}:${pad(Math.floor(n / 60) % 60)}:${pad(n % 60)}`;
}
/** Compact interval: `42s`, `12m 05s`, `3h 10m`, `5d 02h`. */
export function fmtSpan(s: Num): string {
  if (bad(s) || Math.abs(s) >= 1e29) return NONE;
  const sign = s < 0 ? '-' : '',
    n = Math.round(Math.abs(s));
  if (n < 60) return `${sign}${n}s`;
  if (n < 3600) return `${sign}${Math.floor(n / 60)}m ${pad(n % 60)}s`;
  if (n < 86400) return `${sign}${Math.floor(n / 3600)}h ${pad(Math.floor(n / 60) % 60)}m`;
  return `${sign}${group(Math.floor(n / 86400))}d ${pad(Math.floor(n / 3600) % 24)}h`;
}
export const fmtEta = (s: Num): string => (bad(s) || Math.abs(s) >= 1e29 ? '' : `${s < 0 ? 'T+' : 'T-'}${fmtSpan(Math.abs(s))}`);
/** Turns identifiers such as `surface_prograde` into words. */
export const words = (s: string): string => {
  const t = s.replaceAll('_', ' ');
  return t.charAt(0).toUpperCase() + t.slice(1);
};
