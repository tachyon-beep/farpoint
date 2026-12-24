import * as THREE from 'three';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { type V3, add, scale, TAU } from '../src/core/vec.ts';
import { kepler, orbitInfo } from '../src/core/orbit.ts';

/** Pixel-width polyline whose vertices are rewritten every frame relative to the view origin. */
export class FatLine {
  readonly mesh: LineSegments2;
  readonly mat: LineMaterial;
  private readonly pos: THREE.InstancedInterleavedBuffer;
  private readonly col: THREE.InstancedInterleavedBuffer;
  private readonly cap: number;

  constructor(cap: number, width: number) {
    const g = new LineSegmentsGeometry();
    g.setPositions(new Float32Array(cap * 6));
    g.setColors(new Float32Array(cap * 6));
    this.cap = cap;
    this.pos = (g.getAttribute('instanceStart') as THREE.InterleavedBufferAttribute).data as THREE.InstancedInterleavedBuffer;
    this.col = (g.getAttribute('instanceColorStart') as THREE.InterleavedBufferAttribute).data as THREE.InstancedInterleavedBuffer;
    this.mat = new LineMaterial({ linewidth: width, vertexColors: true, transparent: true, depthWrite: false });
    this.mesh = new LineSegments2(g, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
  }
  /** `fade` is the brightness at the far end of the line; `dash` skips every other segment. */
  set(pts: V3[], offset: V3, color: THREE.Color, fade = 1, dash = false): void {
    const P = this.pos.array as Float32Array,
      C = this.col.array as Float32Array,
      last = pts.length - 1;
    let n = 0;
    for (let i = 0; i < last && n < this.cap; i++) {
      if (dash && i & 1) continue;
      const a = pts[i],
        b = pts[i + 1],
        o = n * 6,
        k0 = 1 + (fade - 1) * (i / last),
        k1 = 1 + (fade - 1) * ((i + 1) / last);
      for (let j = 0; j < 3; j++) {
        P[o + j] = a[j] + offset[j];
        P[o + 3 + j] = b[j] + offset[j];
      }
      C[o] = color.r * k0;
      C[o + 1] = color.g * k0;
      C[o + 2] = color.b * k0;
      C[o + 3] = color.r * k1;
      C[o + 4] = color.g * k1;
      C[o + 5] = color.b * k1;
      n++;
    }
    this.pos.needsUpdate = this.col.needsUpdate = true;
    this.mesh.geometry.instanceCount = n;
    this.mesh.visible = n > 0;
  }
  hide(): void {
    this.mesh.visible = false;
  }
}

/** Reuses lines from frame to frame; those not requested again are hidden. */
export class LinePool {
  readonly group = new THREE.Group();
  private readonly lines: FatLine[] = [];
  private used = 0;
  begin(): void {
    this.used = 0;
  }
  next(width: number, opacity = 1): FatLine {
    let l = this.lines[this.used++];
    if (!l) {
      l = new FatLine(440, width);
      this.lines.push(l);
      this.group.add(l.mesh);
    }
    l.mat.linewidth = width;
    l.mat.opacity = opacity;
    return l;
  }
  end(): void {
    for (let i = this.used; i < this.lines.length; i++) this.lines[i].hide();
  }
}

/**
 * Points along a conic from state (r, v) at `t` until `end` (a full revolution when null or longer than one).
 * Samples cluster at the start so the line passes exactly through the current position at any zoom.
 */
export function conicPoints(mu: number, r: V3, v: V3, t: number, end: number | null, rMax: number, n = 300): V3[] {
  const o = orbitInfo(mu, r, v, t),
    p = o.pe * (1 + o.ecc);
  if (!(p > 1)) return [];
  const cO = Math.cos(o.lan),
    sO = Math.sin(o.lan),
    ci = Math.cos(o.inc),
    si = Math.sin(o.inc),
    cw = Math.cos(o.argp),
    sw = Math.sin(o.argp);
  const P: V3 = [cO * cw - sO * sw * ci, sO * cw + cO * sw * ci, sw * si],
    Q: V3 = [-cO * sw - sO * cw * ci, -sO * sw + cO * cw * ci, cw * si];
  const nu0 = o.ecc >= 1 && o.nu > Math.PI ? o.nu - TAU : o.nu;
  let nu1: number,
    full = false;
  if (o.ecc < 1 && (end === null || end - t >= o.period)) {
    nu1 = nu0 + TAU;
    full = true;
  } else if (end !== null) {
    if (end <= t) return [];
    const e = orbitInfo(mu, ...rv(kepler(mu, r, v, end - t)), end);
    nu1 = o.ecc >= 1 ? (e.nu > Math.PI ? e.nu - TAU : e.nu) : e.nu;
    if (o.ecc < 1) while (nu1 <= nu0) nu1 += TAU;
  } else nu1 = Math.acos(-1 / o.ecc) - 1e-3;
  // Trim escape legs at the drawing limit.
  if (rMax * (1 + o.ecc) > p && o.ecc > 0) {
    const c = (p / rMax - 1) / o.ecc;
    if (c > -1 && c < 1 && o.ecc >= 1) nu1 = Math.min(nu1, Math.max(nu0 + 1e-3, Math.acos(c)));
  }
  const span = nu1 - nu0,
    at = (nu: number): V3 => {
      const c = Math.cos(nu),
        s = Math.sin(nu),
        m = p / (1 + o.ecc * c);
      return add(scale(P, m * c), scale(Q, m * s));
    };
  // The first (and on closed orbits the last) CLOSE steps are respaced geometrically down to nothing.
  const out: V3[] = [r],
    step = span / n,
    CLOSE = 10,
    SUB = 56,
    near = (j: number): number => step * CLOSE * 0.74 ** j;
  for (let j = SUB; j > 0; j--) out.push(at(nu0 + near(j)));
  for (let i = CLOSE; i <= n - (full ? CLOSE : 1); i++) out.push(at(nu0 + step * i));
  if (full) for (let j = 1; j <= SUB; j++) out.push(at(nu1 - near(j)));
  out.push(full ? r : at(nu1));
  return out;
}
const rv = (s: { r: V3; v: V3 }): [V3, V3] => [s.r, s.v];

/** Circle of the given radius facing direction `n`. */
export function circlePoints(radius: number, a: V3, b: V3, n = 160): V3[] {
  return Array.from({ length: n + 1 }, (_, i) => {
    const x = (i / n) * TAU;
    return add(scale(a, radius * Math.cos(x)), scale(b, radius * Math.sin(x)));
  });
}
