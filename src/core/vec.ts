/** Minimal vector and quaternion maths. Vectors are plain tuples so state stays JSON. */
export type V3 = [number, number, number];
/** Quaternion as [x, y, z, w]; rotates vessel-frame vectors into the inertial frame. */
export type Quat = [number, number, number, number];

export const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
/** a + b * s */
export const madd = (a: V3, b: V3, s: number): V3 => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
export const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len = (a: V3): number => Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]);
export const norm = (a: V3): V3 => {
  const l = len(a);
  return l > 0 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 1];
};
export const dist = (a: V3, b: V3): number => len(sub(a, b));
export const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);
export const DEG = Math.PI / 180;
export const TAU = Math.PI * 2;
export const angleBetween = (a: V3, b: V3): number => Math.atan2(len(cross(a, b)), dot(a, b));
/** Wrap to [0, m). */
export const mod = (x: number, m: number): number => ((x % m) + m) % m;
export const rotZ = (a: V3, angle: number): V3 => {
  const c = Math.cos(angle),
    s = Math.sin(angle);
  return [a[0] * c - a[1] * s, a[0] * s + a[1] * c, a[2]];
};
/** Any unit vector perpendicular to a. */
export const perp = (a: V3): V3 => norm(cross(a, Math.abs(a[2]) < 0.9 * len(a) ? [0, 0, 1] : [1, 0, 0]));

export const qrot = (q: Quat, v: V3): V3 => {
  const [x, y, z, w] = q;
  const tx = 2 * (y * v[2] - z * v[1]),
    ty = 2 * (z * v[0] - x * v[2]),
    tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + y * tz - z * ty, v[1] + w * ty + z * tx - x * tz, v[2] + w * tz + x * ty - y * tx];
};
export const qconj = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];
export const qmul = (a: Quat, b: Quat): Quat => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
export const qnorm = (q: Quat): Quat => {
  const l = Math.hypot(q[0], q[1], q[2], q[3]);
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
};
export const qaxis = (axis: V3, angle: number): Quat => {
  const s = Math.sin(angle / 2);
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angle / 2)];
};
/** Shortest rotation taking unit vector a to unit vector b. */
export const qbetween = (a: V3, b: V3): Quat => {
  const d = dot(a, b);
  if (d < -0.999999) return qaxis(perp(a), Math.PI);
  const c = cross(a, b);
  return qnorm([c[0], c[1], c[2], 1 + d]);
};
