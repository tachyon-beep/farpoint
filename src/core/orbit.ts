import { type V3, add, cross, dot, len, scale, sub, norm, mod, TAU, clamp, madd } from './vec.ts';

/** Classical elements; angles in radians. Hyperbolic orbits have sma < 0. */
export interface Elements {
  sma: number;
  ecc: number;
  inc: number;
  lan: number;
  argp: number;
  /** Mean anomaly at epoch. */
  m0: number;
  epoch: number;
}

/** A conic about `body`, given by the state at time t. */
export interface Conic {
  body: string;
  t: number;
  r: V3;
  v: V3;
}

const stumpff = (z: number): [number, number] => {
  if (z > 1e-3) {
    const s = Math.sqrt(z);
    return [(1 - Math.cos(s)) / z, (s - Math.sin(s)) / (z * s)];
  }
  if (z < -1e-3) {
    const s = Math.sqrt(-z);
    return [(Math.cosh(s) - 1) / -z, (Math.sinh(s) - s) / (-z * s)];
  }
  return [1 / 2 - z / 24 + (z * z) / 720, 1 / 6 - z / 120 + (z * z) / 5040];
};

/** Two-body propagation by universal variables. */
export function kepler(mu: number, r0: V3, v0: V3, dt: number): { r: V3; v: V3 } {
  if (dt === 0) return { r: r0, v: v0 };
  const rm = len(r0),
    vr = dot(r0, v0) / rm,
    alpha = 2 / rm - dot(v0, v0) / mu,
    sq = Math.sqrt(mu);
  if (alpha > 0) {
    const period = TAU / (sq * Math.pow(alpha, 1.5));
    if (Math.abs(dt) > period) dt %= period;
  }
  let x: number;
  if (alpha > 1e-12) x = sq * dt * alpha;
  else if (alpha < -1e-12) {
    const a = 1 / alpha,
      s = Math.sign(dt);
    x = s * Math.sqrt(-a) * Math.log((-2 * mu * alpha * dt) / (rm * vr + s * Math.sqrt(-mu * a) * (1 - rm * alpha)));
    if (!Number.isFinite(x)) x = (sq * dt) / rm;
  } else x = (sq * dt) / rm;
  // Laguerre-Conway iteration, kept inside a bracket: the equation is monotonic, so it cannot diverge.
  const target = sq * dt,
    k = (rm * vr) / sq,
    n = 5;
  let c = 0,
    s = 0,
    z = 0,
    lo = dt > 0 ? 0 : -Infinity,
    hi = dt > 0 ? Infinity : 0;
  const inside = (y: number): number =>
    y > lo && y < hi ? y : lo === -Infinity ? hi * 2 - 1e-3 : hi === Infinity ? lo * 2 + 1e-3 : (lo + hi) / 2;
  x = inside(x);
  for (let i = 0; i < 200; i++) {
    z = alpha * x * x;
    [c, s] = stumpff(z);
    const f = k * x * x * c + (1 - alpha * rm) * x * x * x * s + rm * x - target;
    if (!Number.isFinite(f)) {
      if (x > 0) hi = x;
      else lo = x;
      x = (lo + hi) / 2;
      continue;
    }
    if (f > 0) hi = x;
    else lo = x;
    const f1 = k * x * (1 - z * s) + (1 - alpha * rm) * x * x * c + rm;
    const f2 = k * (1 - z * c) + (1 - alpha * rm) * x * (1 - z * s);
    const disc = Math.sqrt(Math.abs((n - 1) * (n - 1) * f1 * f1 - n * (n - 1) * f * f2));
    const dx = (n * f) / (f1 + (f1 >= 0 ? disc : -disc));
    if (Math.abs(dx) < 1e-11 * Math.max(1, Math.abs(x))) {
      x -= dx;
      break;
    }
    x = inside(x - dx);
  }
  z = alpha * x * x;
  [c, s] = stumpff(z);
  const f = 1 - (x * x * c) / rm,
    g = dt - (x * x * x * s) / sq;
  const r = add(scale(r0, f), scale(v0, g)),
    r1 = len(r);
  const fd = (sq / (r1 * rm)) * x * (z * s - 1),
    gd = 1 - (x * x * c) / r1;
  return { r, v: add(scale(r0, fd), scale(v0, gd)) };
}

export function elementsToState(mu: number, e: Elements, t: number): { r: V3; v: V3 } {
  const n = Math.sqrt(mu / Math.abs(e.sma) ** 3);
  const M = e.m0 + n * (t - e.epoch);
  const nu = trueFromMean(M, e.ecc);
  const p = e.sma * (1 - e.ecc * e.ecc),
    rm = p / (1 + e.ecc * Math.cos(nu)),
    h = Math.sqrt(mu / p);
  return {
    r: planeToInertial([rm * Math.cos(nu), rm * Math.sin(nu)], e),
    v: planeToInertial([-h * Math.sin(nu), h * (e.ecc + Math.cos(nu))], e),
  };
}

function planeToInertial([x, y]: [number, number], e: Elements): V3 {
  const cO = Math.cos(e.lan),
    sO = Math.sin(e.lan),
    ci = Math.cos(e.inc),
    si = Math.sin(e.inc);
  const cw = Math.cos(e.argp),
    sw = Math.sin(e.argp);
  return [
    (cO * cw - sO * sw * ci) * x + (-cO * sw - sO * cw * ci) * y,
    (sO * cw + cO * sw * ci) * x + (-sO * sw + cO * cw * ci) * y,
    sw * si * x + cw * si * y,
  ];
}

function trueFromMean(M: number, e: number): number {
  if (e < 1) {
    M = mod(M + Math.PI, TAU) - Math.PI;
    let E = e < 0.8 ? M : Math.PI * Math.sign(M || 1);
    for (let i = 0; i < 50; i++) {
      const d = (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E));
      E -= d;
      if (Math.abs(d) < 1e-14) break;
    }
    return 2 * Math.atan2(Math.sqrt(1 + e) * Math.sin(E / 2), Math.sqrt(1 - e) * Math.cos(E / 2));
  }
  let H = Math.asinh(M / e);
  for (let i = 0; i < 50; i++) {
    const d = (e * Math.sinh(H) - H - M) / (e * Math.cosh(H) - 1);
    H -= d;
    if (Math.abs(d) < 1e-14) break;
  }
  return 2 * Math.atan(Math.sqrt((e + 1) / (e - 1)) * Math.tanh(H / 2));
}

function meanFromTrue(nu: number, e: number): number {
  if (e < 1) {
    const E = 2 * Math.atan2(Math.sqrt(1 - e) * Math.sin(nu / 2), Math.sqrt(1 + e) * Math.cos(nu / 2));
    return E - e * Math.sin(E);
  }
  const H = 2 * Math.atanh(clamp(Math.sqrt((e - 1) / (e + 1)) * Math.tan(nu / 2), -1 + 1e-15, 1 - 1e-15));
  return e * Math.sinh(H) - H;
}

/** Shape and timing of an orbit. Radii are from the body centre; apoapsis and period are Infinity on escape. */
export interface OrbitInfo extends Elements {
  pe: number;
  ap: number;
  period: number;
  nu: number;
  /** Seconds to the next periapsis; negative after periapsis on a hyperbola. */
  tPe: number;
  tAp: number;
  h: V3;
  n: number;
}

export function orbitInfo(mu: number, r: V3, v: V3, t = 0): OrbitInfo {
  const rm = len(r),
    h = cross(r, v),
    hm = len(h);
  const ev = sub(scale(cross(v, h), 1 / mu), scale(r, 1 / rm));
  let ecc = len(ev);
  // Energy, not eccentricity, decides whether a nearly radial path is bound.
  const p = (hm * hm) / mu,
    inv = 2 / rm - dot(v, v) / mu;
  if (Math.abs(ecc - 1) < 1e-9 || ecc < 1 !== inv > 0) ecc = inv > 0 ? 1 - 1e-9 : 1 + 1e-9;
  const sma = Math.abs(inv) * rm > 1e-12 ? 1 / inv : p / (1 - ecc * ecc),
    inc = Math.acos(clamp(h[2] / (hm || 1), -1, 1));
  const node: V3 = [-h[1], h[0], 0],
    equatorial = Math.hypot(h[0], h[1]) < 1e-9 * hm,
    circular = ecc < 1e-9;
  const nodeDir: V3 = equatorial ? [1, 0, 0] : norm(node);
  const lan = equatorial ? 0 : mod(Math.atan2(node[1], node[0]), TAU);
  const hn = scale(h, 1 / (hm || 1)),
    nodeP = cross(hn, nodeDir);
  const peDir = circular ? nodeDir : scale(ev, 1 / ecc);
  const argp = mod(Math.atan2(dot(peDir, nodeP), dot(peDir, nodeDir)), TAU);
  const nu = mod(Math.atan2(dot(r, cross(hn, peDir)), dot(r, peDir)), TAU);
  const n = Math.sqrt(mu / Math.abs(sma) ** 3),
    M = meanFromTrue(ecc < 1 ? nu : nu > Math.PI ? nu - TAU : nu, ecc);
  const period = ecc < 1 ? TAU / n : Infinity;
  return {
    sma,
    ecc,
    inc,
    lan,
    argp,
    m0: ecc < 1 ? mod(M, TAU) : M,
    epoch: t,
    pe: p / (1 + ecc),
    ap: ecc < 1 ? sma * (1 + ecc) : Infinity,
    period,
    nu,
    h,
    n,
    tPe: ecc < 1 ? mod(-M, TAU) / n : -M / n,
    tAp: ecc < 1 ? mod(Math.PI - M, TAU) / n : Infinity,
  };
}

/** Seconds until radius R is next crossed in the given direction, or null when it never is. */
export function timeToRadius(o: OrbitInfo, R: number, outbound: boolean): number | null {
  if (R < o.pe || R > o.ap) return null;
  const p = o.pe * (1 + o.ecc),
    c = (p / R - 1) / o.ecc;
  if (!(Math.abs(c) <= 1)) return null;
  const nu = Math.acos(c) * (outbound ? 1 : -1);
  const dt = (meanFromTrue(nu, o.ecc) - o.m0) / o.n;
  if (o.ecc < 1) return mod(dt, o.period);
  return dt >= 0 ? dt : null;
}

/** Seconds until true anomaly nu (radians), or null on a hyperbola when already past. */
export function timeToAnomaly(o: OrbitInfo, nu: number): number | null {
  if (o.ecc < 1) return mod((meanFromTrue(nu, o.ecc) - o.m0) / o.n, o.period);
  nu = mod(nu + Math.PI, TAU) - Math.PI;
  if (Math.abs(nu) >= Math.acos(-1 / o.ecc)) return null;
  const dt = (meanFromTrue(nu, o.ecc) - o.m0) / o.n;
  return dt >= 0 ? dt : null;
}

/** Lambert's problem, single revolution. `normal` picks the transfer direction. Null when unsolvable. */
export function lambert(mu: number, r1: V3, r2: V3, tof: number, normal: V3 = [0, 0, 1]): { v1: V3; v2: V3 } | null {
  const a = len(r1),
    b = len(r2),
    c = cross(r1, r2);
  let dnu = Math.atan2(len(c), dot(r1, r2));
  if (dot(c, normal) < 0) dnu = TAU - dnu;
  const A = Math.sin(dnu) * Math.sqrt((a * b) / (1 - Math.cos(dnu)));
  if (!Number.isFinite(A) || Math.abs(A) < 1e-6 * Math.sqrt(a * b)) return null;
  const sq = Math.sqrt(mu);
  const y = (z: number): number => {
    const [C, S] = stumpff(z);
    return a + b + (A * (z * S - 1)) / Math.sqrt(C);
  };
  const T = (z: number): number => {
    const Y = y(z);
    if (Y < 0) return -1;
    const [C, S] = stumpff(z);
    return (Math.pow(Y / C, 1.5) * S + A * Math.sqrt(Y)) / sq;
  };
  let lo = -400,
    hi = 4 * Math.PI * Math.PI - 1e-6;
  for (let i = 0; i < 90; i++) {
    const m = (lo + hi) / 2;
    if (T(m) < tof) lo = m;
    else hi = m;
  }
  const z = (lo + hi) / 2,
    Y = y(z);
  if (!(Y > 0) || Math.abs(T(z) - tof) > 1e-3 * tof) return null;
  const f = 1 - Y / a,
    g = A * Math.sqrt(Y / mu),
    gd = 1 - Y / b;
  return { v1: scale(madd(r2, r1, -f), 1 / g), v2: scale(sub(scale(r2, gd), r1), 1 / g) };
}
