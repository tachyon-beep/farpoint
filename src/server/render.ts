/** PNG pictures of the system map and of vessels, for multimodal clients. Pure functions of the JSON views. */
import { crc32, deflateSync } from 'node:zlib';
import { type V3, add, len, sub, dot, clamp, TAU } from '../core/vec.ts';
import { type System, bodyAbs } from '../core/bodies.ts';
import { kepler, orbitInfo, timeToRadius } from '../core/orbit.ts';
import type { PartView, PatchView, StateView, SystemView, VesselView } from './contract.ts';

export const WIDTH = 900,
  HEIGHT = 700;
const W = WIDTH,
  H = HEIGHT,
  ROW = W * 3 + 1;

// ---- PNG ----------------------------------------------------------------------------------

function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(data.length + 12);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, data.length + 8)), data.length + 8);
  return out;
}
/** `rows` holds each scanline behind its filter byte. */
function png(rows: Buffer): Buffer {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(W, 0);
  head.writeUInt32BE(H, 4);
  head[8] = 8;
  head[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(rows, { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---- Font ---------------------------------------------------------------------------------

/** 5x7 glyphs for ASCII 32 to 126: five columns each, lowest bit at the top. */
const FONT = Buffer.from(
  '000000000000005f00000007000700147f147f14242a7f2a12231308646236495620500000070000001c2241000041221c002a1c7f1c2a08083e0808008070300008080808080000606000' +
    '20100804023e5149453e00427f400042615149462141454b311814127f1027454545393c4a49493001710905033649494936064949291e' +
    '003636000000563600000814224100141414141400412214080201510906324979413e' +
    '7e1111117e7f494949363e414141227f4141221c7f494949417f090909013e4149497a7f0808087f00417f41002040413f017f081422417f404040407f020c027f7f0408107f3e4141413e' +
    '7f090909063e4151215e7f09192946464949493101017f01013f4040403f1f2040201f3f4038403f631408146307087008076151494543' +
    '007f41410002040810200041417f0004020102044040404040000102040020545454787f484444383844444420384444487f3854545418087e09010218a4a4a47c7f0804047800447d4000' +
    '4080847d007f1028440000417f40007c041804787c080404783844444438fc2424241818242418fc7c080404084854545420043f4440203c4040207c1c2040201c3c4030403c44281028441ca0a0a07c4464544c44' +
    '000836410000007f000000413608001008081008',
  'hex',
);

/** Set pixels of a glyph as [x, y] pairs. Size 2 is smoothed so diagonals do not look blocky. */
const glyphs = new Map<number, number[]>();
function glyph(code: number, size: 1 | 2): number[] {
  const key = code * 4 + size,
    have = glyphs.get(key);
  if (have) return have;
  const at = (code - 32) * 5,
    bit = (x: number, y: number): boolean => x >= 0 && x < 5 && y >= 0 && y < 8 && ((FONT[at + x] >> y) & 1) === 1,
    out: number[] = [];
  for (let y = 0; y < 8; y++)
    for (let x = 0; x < 5; x++) {
      const p = bit(x, y);
      if (size === 1) {
        if (p) out.push(x, y);
        continue;
      }
      const u = bit(x, y - 1),
        r = bit(x + 1, y),
        l = bit(x - 1, y),
        d = bit(x, y + 1);
      if (l === u && l !== d && u !== r ? u : p) out.push(2 * x, 2 * y);
      if (u === r && u !== l && r !== d ? r : p) out.push(2 * x + 1, 2 * y);
      if (d === l && d !== r && l !== u ? l : p) out.push(2 * x, 2 * y + 1);
      if (r === d && r !== u && d !== l ? d : p) out.push(2 * x + 1, 2 * y + 1);
    }
  glyphs.set(key, out);
  return out;
}
const ascii = (s: string): string => s.replace(/[^\x20-\x7e]/gu, '?');
const textW = (s: string, size: number): number => s.length * 6 * size - size;
const cut = (s: string, n: number): string => (s.length > n ? s.slice(0, n - 2) + '..' : s);

// ---- Canvas -------------------------------------------------------------------------------

/** 0xrrggbb */
type Color = number;
const BACK = 0x0b1018,
  TEXT = 0xe6edf3,
  DIM = 0x93a4b5;
const hex = (s: string): Color => parseInt(s.slice(1), 16);
const mix = (a: Color, b: Color, k: number): Color => {
  const c = (s: number): number => Math.round(((a >> s) & 255) + (((b >> s) & 255) - ((a >> s) & 255)) * k) << s;
  return c(16) | c(8) | c(0);
};
interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
/** Flat list x0, y0, x1, y1, ... in pixels. */
type Path = number[];

class Canvas {
  readonly rows = Buffer.alloc(ROW * H);
  /** What a label would cover: 0 nothing, 1 a disc, 2 a faint line, 3 a path. */ readonly ink = new Uint8Array(W * H);
  private readonly cov = new Float32Array(W * H);
  private readonly touched = new Int32Array(W * H);
  private n = 0;

  constructor() {
    for (let i = 0; i < H * ROW; i += ROW)
      for (let x = 1; x < ROW; x += 3) {
        this.rows[i + x] = BACK >> 16;
        this.rows[i + x + 1] = (BACK >> 8) & 255;
        this.rows[i + x + 2] = BACK & 255;
      }
  }

  blend(x: number, y: number, c: Color, a: number): void {
    if (x < 0 || y < 0 || x >= W || y >= H || a <= 0) return;
    const i = y * ROW + 1 + x * 3,
      p = this.rows;
    p[i] += Math.round(((c >> 16) - p[i]) * a);
    p[i + 1] += Math.round((((c >> 8) & 255) - p[i + 1]) * a);
    p[i + 2] += Math.round(((c & 255) - p[i + 2]) * a);
  }
  rect(r: Rect, c: Color, a = 1): void {
    for (let y = Math.round(r.y); y < r.y + r.h; y++) for (let x = Math.round(r.x); x < r.x + r.w; x++) this.blend(x, y, c, a);
  }

  /** Area between two radii, antialiased. */
  ring(cx: number, cy: number, r0: number, r1: number, c: Color, a = 1, ink = 0): void {
    const y1 = Math.min(H - 1, Math.ceil(cy + r1)),
      x1 = Math.min(W - 1, Math.ceil(cx + r1));
    for (let y = Math.max(0, Math.floor(cy - r1)); y <= y1; y++)
      for (let x = Math.max(0, Math.floor(cx - r1)); x <= x1; x++) {
        const d = Math.hypot(x - cx, y - cy);
        if (d < r1 && ink > this.ink[y * W + x]) this.ink[y * W + x] = ink;
        if (d < r1 + 0.5) this.blend(x, y, c, a * Math.min(1, r1 + 0.5 - d) * (r0 > 0 ? clamp(d - r0 + 0.5, 0, 1) : 1));
      }
  }

  /** Polyline of round segments. Overlaps within one call do not darken; `dash` is [on, period] in pixels. */
  stroke(p: Path, width: number, c: Color, a = 1, dash?: [number, number], ink = 0): void {
    let s = 0;
    for (let i = 0; i + 3 < p.length; i += 2) {
      this.segment(p[i], p[i + 1], p[i + 2], p[i + 3], width / 2, s, dash);
      s += Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1]);
    }
    for (let k = 0; k < this.n; k++) {
      const i = this.touched[k],
        v = this.cov[i];
      this.blend(i % W, Math.floor(i / W), c, v * a);
      if (ink > this.ink[i] && v > 0.3) this.ink[i] = ink;
      this.cov[i] = 0;
    }
    this.n = 0;
  }
  private segment(x0: number, y0: number, x1: number, y1: number, half: number, s: number, dash?: [number, number]): void {
    // Liang-Barsky clip against the canvas with room for the line width.
    const dx = x1 - x0,
      dy = y1 - y0,
      m = half + 2,
      L = Math.hypot(dx, dy);
    let t0 = 0,
      t1 = 1;
    for (const [d, q] of [
      [-dx, x0 + m],
      [dx, W + m - x0],
      [-dy, y0 + m],
      [dy, H + m - y0],
    ]) {
      if (d === 0) {
        if (q < 0) return;
      } else if (d < 0) t0 = Math.max(t0, q / d);
      else t1 = Math.min(t1, q / d);
    }
    if (t0 > t1) return;
    const ax = x0 + dx * t0,
      ay = y0 + dy * t0,
      bx = x0 + dx * t1,
      by = y0 + dy * t1,
      ex = bx - ax,
      ey = by - ay,
      e2 = ex * ex + ey * ey || 1;
    const flat = Math.abs(ex) >= Math.abs(ey),
      a0 = flat ? ax : ay,
      a1 = flat ? bx : by,
      b0 = flat ? ay : ax,
      k = a1 === a0 ? 0 : ((flat ? by : bx) - b0) / (a1 - a0),
      reach = (half + 1) * 1.42;
    const lo = Math.min(a0, a1),
      hi = Math.max(a0, a1);
    for (let i = Math.floor(lo - half - 1); i <= hi + half + 1; i++) {
      const mid = b0 + (clamp(i, lo, hi) - a0) * k;
      for (let j = Math.floor(mid - reach); j <= mid + reach; j++) {
        const x = flat ? i : j,
          y = flat ? j : i;
        if (x < 0 || y < 0 || x >= W || y >= H) continue;
        const t = clamp(((x - ax) * ex + (y - ay) * ey) / e2, 0, 1),
          v = Math.min(1, half + 0.5 - Math.hypot(x - ax - ex * t, y - ay - ey * t));
        if (v <= 0 || (dash && (s + L * t0 + t * Math.sqrt(e2)) % dash[1] > dash[0])) continue;
        const at = y * W + x;
        if (this.cov[at] === 0) this.touched[this.n++] = at;
        if (v > this.cov[at]) this.cov[at] = v;
      }
    }
  }

  /** Filled polygon, even-odd, sampled on four sub-rows with exact horizontal coverage. */
  fill(p: Path, c: Color, a = 1): void {
    let top = Infinity,
      bottom = -Infinity;
    for (let i = 1; i < p.length; i += 2) {
      top = Math.min(top, p[i]);
      bottom = Math.max(bottom, p[i]);
    }
    const row = new Float32Array(W);
    for (let y = Math.max(0, Math.floor(top)); y <= Math.min(H - 1, bottom + 1); y++) {
      let used = false;
      for (let k = 0; k < 4; k++) {
        const sy = y - 0.375 + k / 4,
          xs: number[] = [];
        for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2)
          if (p[i + 1] <= sy !== p[j + 1] <= sy) xs.push(p[i] + ((sy - p[i + 1]) / (p[j + 1] - p[i + 1])) * (p[j] - p[i]));
        xs.sort((u, v) => u - v);
        for (let i = 0; i + 1 < xs.length; i += 2)
          for (let x = Math.max(0, Math.round(xs[i])); x <= Math.min(W - 1, Math.round(xs[i + 1])); x++) {
            row[x] += Math.max(0, Math.min(xs[i + 1], x + 0.5) - Math.max(xs[i], x - 0.5)) / 4;
            used = true;
          }
      }
      if (used)
        for (let x = 0; x < W; x++)
          if (row[x] > 0) {
            this.blend(x, y, c, row[x] * a);
            row[x] = 0;
          }
    }
  }

  /** Text with its top left corner at x, y, over a dark outline. Letters stand 7 * size pixels tall; tails hang one more row. */
  text(x: number, y: number, s: string, c: Color, size: 1 | 2 = 2): void {
    x = Math.round(x);
    y = Math.round(y);
    for (const halo of [true, false])
      for (let i = 0; i < s.length; i++) {
        const g = glyph(s.charCodeAt(i), size),
          gx = x + i * 6 * size;
        for (let k = 0; k < g.length; k += 2) {
          if (!halo) {
            this.blend(gx + g[k], y + g[k + 1], c, 1);
            continue;
          }
          for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) this.blend(gx + g[k] + u, y + g[k + 1] + v, BACK, 0.7);
        }
      }
  }
  png(): Buffer {
    return png(this.rows);
  }
}

const closed = (p: Path): Path => [...p, p[0], p[1]];

// ---- Labels -------------------------------------------------------------------------------

interface Label {
  x: number;
  y: number;
  /** Clearance from the point, px. */ gap: number;
  text: string;
  color: Color;
  /** Placed first when higher; below 3 it is dropped rather than moved far away. */ rank: number;
}
const COVER = [0, 0.04, 1, 3];
const SIDES = [
  [1, 0],
  [-1, 0],
  [0.75, -0.75],
  [0.75, 0.75],
  [-0.75, -0.75],
  [-0.75, 0.75],
  [0, -1],
  [0, 1],
];

/** Puts each label at the cheapest free spot around its point, with a leader when it ends up away from it. */
function placeLabels(cv: Canvas, labels: Label[], taken: Rect[]): void {
  const h = 16;
  labels.sort((a, b) => b.rank - a.rank);
  for (const l of labels) {
    const w = textW(l.text, 2);
    let best: Rect | null = null,
      cost = Infinity,
      far = 0;
    for (const extra of l.rank < 3 ? [0, 8, 18] : [0, 8, 18, 34, 56, 84, 120, 160])
      for (let i = 0; i < 8; i++) {
        const [dx, dy] = SIDES[i],
          ax = l.x + dx * (l.gap + extra),
          ay = l.y + dy * (l.gap + extra);
        const r = {
          x: Math.round(dx > 0 ? ax : dx < 0 ? ax - w : ax - w / 2),
          y: Math.round(dy > 0 ? ay : dy < 0 ? ay - h : ay - h / 2),
          w,
          h,
        };
        let c = extra * 0.6 + i;
        if (
          c >= cost ||
          r.x < 4 ||
          r.y < 4 ||
          r.x + w > W - 4 ||
          r.y + h > H - 4 ||
          taken.some((t) => r.x < t.x + t.w + 4 && t.x < r.x + w + 4 && r.y < t.y + t.h + 2 && t.y < r.y + h + 2)
        )
          continue;
        for (let y = r.y; y < r.y + h; y += 2) for (let x = r.x; x < r.x + w; x += 2) c += COVER[cv.ink[y * W + x]];
        if (c < cost) {
          cost = c;
          best = r;
          far = extra;
        }
      }
    if (!best) continue;
    taken.push(best);
    if (far > 10) {
      const x = clamp(l.x, best.x - 3, best.x + w + 3),
        y = clamp(l.y, best.y - 1, best.y + h),
        d = Math.hypot(x - l.x, y - l.y) || 1,
        k = Math.min(1, (l.gap - 2) / d);
      cv.stroke([l.x + (x - l.x) * k, l.y + (y - l.y) * k, x, y], 1, l.color, 0.6);
    }
    cv.text(best.x, best.y + 1, l.text, l.color);
  }
}

// ---- Numbers ------------------------------------------------------------------------------

const group = (x: number, digits = 0): string => {
  const [i, f] = (Math.abs(x) < 0.5 * 10 ** -digits ? 0 : x).toFixed(digits).split('.');
  return i.replace(/\B(?=(\d{3})+$)/g, ',') + (f ? '.' + f : '');
};
const km = (m: number): string => `${group(m / 1000, Math.abs(m) < 1e6 ? 1 : 0)} km`;
/** Largest 1, 2 or 5 times a power of ten that is not above x. */
const nice = (x: number): number => {
  const p = 10 ** Math.floor(Math.log10(x));
  return (x >= 5 * p ? 5 : x >= 2 * p ? 2 : 1) * p;
};

// ---- Map ----------------------------------------------------------------------------------

/** One colour per successive patch, starting in the order the viewer uses. */
const PATCH = [0x4fc3f7, 0xffb454, 0xc792ea, 0x7fd88f, 0xff8a80, 0xffe082, 0x6f8dff, 0xf06fc0, 0x4fd6c0];
const NODE = 0xffd54f,
  WARN = 0xff6b5e,
  OTHER = 0x8fa3b5,
  DEBRIS = 0x7b8794,
  ROCK = 0xc8a27a;

interface LegendRow {
  text: string;
  color: Color;
  swatch: boolean;
}

/** Points of a conic from (r, v) over dt seconds as a function of u in 0..1, evenly spread in eccentric anomaly. With dt null: one revolution, or out to radius `far`. */
function arc(mu: number, r: V3, v: V3, dt: number | null, far: number): (u: number) => V3 {
  const sq = Math.sqrt(mu),
    rm = len(r),
    sigma = dot(r, v) / sq,
    alpha = 2 / rm - dot(v, v) / mu || 1e-30,
    k = Math.sqrt(Math.abs(alpha));
  let end = TAU;
  if (alpha < 0 || (dt !== null && dt < TAU / (sq * k ** 3))) {
    const t = dt ?? far / (sq * k),
      e = kepler(mu, r, v, t);
    end = (alpha * sq * t + dot(e.r, e.v) / sq - sigma) * k;
  }
  return (u) => {
    const x = end * u,
      h = alpha > 0 ? Math.sin(x / 2) : Math.sinh(x / 2),
      c = (2 * h * h) / Math.abs(alpha),
      s = (alpha > 0 ? Math.sin(x) : Math.sinh(x)) / k;
    const f = 1 - c / rm,
      g = (sigma * c + rm * s) / sq;
    return [r[0] * f + v[0] * g, r[1] * f + v[1] * g, r[2] * f + v[2] * g];
  };
}

/** Samples a curve finely where it is on the canvas and coarsely elsewhere. */
function trace(at: (u: number) => [number, number]): Path {
  const out: Path = [],
    n = 48;
  const split = (u0: number, a: [number, number], u1: number, b: [number, number], depth: number): void => {
    const um = (u0 + u1) / 2,
      m = at(um),
      L = Math.abs(b[0] - a[0]) + Math.abs(b[1] - a[1]);
    const seen =
      Math.max(a[0], b[0], m[0]) + L > 0 &&
      Math.min(a[0], b[0], m[0]) - L < W &&
      Math.max(a[1], b[1], m[1]) + L > 0 &&
      Math.min(a[1], b[1], m[1]) - L < H;
    if (seen && depth < 22 && Math.hypot(m[0] - (a[0] + b[0]) / 2, m[1] - (a[1] + b[1]) / 2) > 0.15) {
      split(u0, a, um, m, depth + 1);
      split(um, m, u1, b, depth + 1);
    } else out.push(b[0], b[1]);
  };
  let a = at(0);
  out.push(a[0], a[1]);
  for (let i = 0; i < n; i++) {
    const b = at((i + 1) / n);
    split(i / n, a, (i + 1) / n, b, 0);
    a = b;
  }
  return out;
}
/** Larger side of the bounding box, and whether any of the path is on the canvas. */
function extent(p: Path): { size: number; seen: boolean } {
  let x0 = Infinity,
    x1 = -Infinity,
    y0 = Infinity,
    y1 = -Infinity,
    seen = false;
  for (let i = 0; i < p.length; i += 2) {
    const x = p[i],
      y = p[i + 1];
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
    seen ||= x >= 0 && y >= 0 && x < W && y < H;
  }
  return { size: Math.max(x1 - x0, y1 - y0), seen };
}

/** Farthest distance from the body reached on a patch. */
function reach(mu: number, p: PatchView): number {
  const o = orbitInfo(mu, p.r, p.v, p.t),
    dt = p.end === null ? Infinity : p.end - p.t;
  return Math.max(len(p.r), Number.isFinite(dt) ? len(kepler(mu, p.r, p.v, dt).r) : 0, o.tAp <= dt && Number.isFinite(o.ap) ? o.ap : 0);
}

/**
 * Map seen from +Z: +X right, +Y up, centred on a body, or on the body a vessel is at. `span` is the half-width in metres.
 * By default a body shows all its moons (the star: planets) and vessels; a vessel shows its own predicted path.
 */
export function renderMap(view: StateView, system: SystemView, opts: { focus: string; span?: number }): Buffer {
  const { ut } = view,
    bodies = system.bodies,
    sys = system as unknown as System,
    me = view.vessels.find((v) => v.id === opts.focus),
    home = me?.body ?? opts.focus,
    hub = Object.hasOwn(bodies, home) ? bodies[home] : null;
  if (!hub) throw new Error(`No body or vessel '${opts.focus}'.`);
  const cv = new Canvas(),
    cx = W / 2,
    cy = H / 2,
    labels: Label[] = [],
    taken: Rect[] = [];
  /** Place of a body relative to the centre body at a time. */
  const place = (id: string, t: number): V3 => (id === home ? [0, 0, 0] : sub(bodyAbs(sys, id, t).r, bodyAbs(sys, home, t).r));
  const now = new Map(system.order.map((id) => [id, place(id, ut)]));

  // Wreckage counts only when asked for. Objects without a prediction coast along their present orbit.
  const craft = view.vessels.filter((v) => v.kind !== 'debris' || v === me),
    paths = new Map(
      craft.map((v) => [
        v.id,
        (v.patches.length || v.ground ? v.patches : [{ body: v.body, t: ut, end: null, reason: 'orbit', r: v.r, v: v.v }]).map(
          (p): PatchView => {
            if (p.end !== null) return p;
            // Inside an atmosphere the prediction does not look for the ground, so the arc is cut there.
            const b = bodies[p.body],
              o = orbitInfo(b.mu, p.r, p.v, p.t),
              fall = timeToRadius(o, b.radius, false),
              leave = b.soi === null ? null : timeToRadius(o, b.soi, true);
            return fall !== null
              ? { ...p, end: p.t + fall, reason: 'surface' }
              : leave !== null
                ? { ...p, end: p.t + leave, reason: 'exit' }
                : p;
          },
        ),
      ]),
    );

  let span = opts.span;
  if (span === undefined) {
    let far = (hub.radius + (hub.atm?.height ?? 0)) * 1.12;
    if (!me)
      for (const b of Object.values(bodies)) if (b.parent === home) far = Math.max(far, b.orbit!.sma * (1 + b.orbit!.ecc) + b.radius);
    for (const v of me ? [me] : craft) {
      if (v.body === home) far = Math.max(far, len(v.r) * 1.05);
      for (const p of paths.get(v.id)!) {
        if (p.body === home) far = Math.max(far, reach(hub.mu, p));
        // What follows an encounter would dwarf the way there, so the view ends with it.
        else if (bodies[p.body].parent === home) {
          far = Math.max(far, len(place(p.body, p.t)) + bodies[p.body].soi!);
          break;
        }
      }
    }
    span = (far * W) / 2 / (H / 2 - 46);
  }
  const k = W / 2 / span,
    sx = (r: V3): number => cx + r[0] * k,
    sy = (r: V3): number => cy - r[1] * k;
  const onCanvas = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < W && y < H;
  const curve = (base: V3, at: (u: number) => V3): Path =>
    trace((u) => {
      const r = at(u);
      return [cx + (base[0] + r[0]) * k, cy - (base[1] + r[1]) * k];
    });
  const circle = (c: V3, r: number): Path => curve(c, (u) => [r * Math.cos(u * TAU), r * Math.sin(u * TAU), 0]);
  const eta = (t: number): string => `${t < ut ? '-' : '+'}${group(Math.abs(t - ut))} s`;

  // Bodies, except moons too close to their planet to tell apart.
  const chain = new Set<string>(),
    names: (() => void)[] = [];
  for (let b: string | null = home; b; b = bodies[b].parent) chain.add(b);
  const shown = system.order.filter((id) => chain.has(id) || bodies[id].orbit!.sma * k > 12);
  const soi = (c: V3, id: string, named: boolean): void => {
    const R = (bodies[id].soi ?? 0) * k;
    if (R < 8) return;
    cv.stroke(circle(c, bodies[id].soi!), 1.2, 0x6f879c, 0.8, [6, 12], 2);
    const x = sx(c),
      y = sy(c) - R;
    if (named && R > 40 && onCanvas(x, y)) labels.push({ x, y, gap: 5, text: `${bodies[id].name} SOI`, color: 0x8ba0b3, rank: 1 });
  };
  for (const id of shown) {
    const b = bodies[id];
    if (b.parent && !chain.has(id)) {
      const mu = bodies[b.parent].mu,
        s = sub(bodyAbs(sys, id, ut).r, bodyAbs(sys, b.parent, ut).r),
        v = sub(bodyAbs(sys, id, ut).v, bodyAbs(sys, b.parent, ut).v);
      cv.stroke(curve(now.get(b.parent)!, arc(mu, s, v, null, 0)), 1.2, mix(hex(b.hue), 0x9fb0c0, 0.3), 0.6, undefined, 2);
    }
    soi(now.get(id)!, id, true);
  }
  for (const id of shown) {
    const b = bodies[id],
      c = now.get(id)!,
      x = sx(c),
      y = sy(c),
      R = Math.max(3, b.radius * k),
      hue = hex(b.hue);
    if (x + R < 0 || x - R > W || y + R < 0 || y - R > H) continue;
    if (b.atm) {
      const top = (b.radius + b.atm.height) * k;
      if (top - R > 1.5) {
        cv.ring(x, y, R, top, 0x7fb4d8, 0.22);
        cv.ring(x, y, top - 0.5, top + 0.5, 0x7fb4d8, 0.7);
      }
    }
    cv.ring(x, y, 0, R, hue, 1, R > 8 ? 1 : 0);
    if (R > 6) cv.ring(x, y, R - 1, R, mix(hue, 0xffffff, 0.35), 0.8);
    if (R < 60) {
      taken.push({ x: x - R * 0.8, y: y - R * 0.8, w: R * 1.6, h: R * 1.6 });
      labels.push({ x, y, gap: R + 7, text: b.name, color: mix(hue, 0xffffff, 0.45), rank: id === home ? 5 : 4 });
    } else {
      const w = textW(b.name, 2);
      taken.push({ x: x - w / 2, y: y + 12, w, h: 16 });
      names.push(() => cv.text(x - w / 2, y + 12, b.name, mix(hue, 0xffffff, 0.8)));
    }
  }

  // Predicted paths. Later patches go beneath earlier ones.
  const legend: LegendRow[] = [],
    jobs: (() => void)[] = [],
    tint = new Map<string, Color>();
  /** A path about a body that the centre itself orbits is drawn relative to the moving centre, so it meets the arcs before and after it, for up to a quarter of the centre's orbit. */
  const quarter = hub.orbit ? (TAU / 4) * Math.sqrt(hub.orbit.sma ** 3 / bodies[hub.parent!].mu) : 0,
    outer = (id: string): boolean => id !== home && chain.has(id);
  const course = (p: PatchView): Path => {
    const mu = bodies[p.body].mu,
      dt = p.end === null ? null : p.end - p.t;
    if (!outer(p.body)) return curve(place(p.body, p.t), arc(mu, p.r, p.v, dt, Math.max(span * 8, len(p.r) * 4)));
    const T = Math.min(dt ?? Infinity, orbitInfo(mu, p.r, p.v).period, quarter);
    return curve([0, 0, 0], (u) => add(kepler(mu, p.r, p.v, T * u).r, place(p.body, p.t + T * u)));
  };
  let used = 0;
  for (const v of craft) {
    const own = !me || v === me,
      rows: LegendRow[] = [],
      sizes: number[] = [],
      patches = paths.get(v.id)!;
    tint.set(v.id, v === me ? 0xffffff : v.kind === 'rock' ? ROCK : OTHER);
    for (const [i, p] of (own ? patches : patches.slice(0, 1)).entries()) {
      const b = bodies[p.body],
        base = place(p.body, p.t),
        dt = p.end === null ? null : p.end - p.t,
        pts = course(p),
        { size, seen } = extent(pts);
      sizes.push(size);
      if (size < 6 || (!me && !seen)) continue;
      const color = own ? PATCH[used++ % PATCH.length] : tint.get(v.id)!;
      if (!me && i === 0) tint.set(v.id, color);
      jobs.unshift(() => cv.stroke(pts, own ? 2.2 : 1.2, color, own ? 1 : 0.6, undefined, own ? 3 : 2));
      if (!own) continue;
      const next = patches[i + 1],
        end = p.end === null ? null : add(place(p.body, outer(p.body) ? p.end : p.t), kepler(b.mu, p.r, p.v, dt!).r),
        when = p.end === null ? '' : ` ${eta(p.end)}`;
      rows.push({
        text: `${b.name}${p.reason === 'orbit' ? (dt === null && orbitInfo(b.mu, p.r, p.v).ecc >= 1 ? ' escape' : ' orbit') : ` > ${(p.reason === 'enter' || p.reason === 'exit') && next ? bodies[next.body].name : p.reason}`}${when}`,
        color,
        swatch: true,
      });
      if (i > 0 && p.body !== home && !chain.has(p.body)) {
        // The moon or planet where it will be when the vessel arrives.
        soi(base, p.body, false);
        const R = Math.max(3.5, b.radius * k),
          x = sx(base),
          y = sy(base);
        cv.stroke(circle(base, R / k), 1.4, hex(b.hue));
        if (onCanvas(x, y)) {
          taken.push({ x: x - R, y: y - R, w: 2 * R, h: 2 * R });
          labels.push({ x, y, gap: R + 6, text: `${b.name} at ${eta(p.t)}`, color: mix(hex(b.hue), 0xffffff, 0.3), rank: 3 });
        }
      }
      const o = orbitInfo(b.mu, p.r, p.v, p.t),
        stop = Math.min(dt ?? Infinity, outer(p.body) ? quarter : Infinity);
      const tick = (at: number, R: number, name: string): void => {
        if (!(at >= 0 && at <= stop && R > b.radius) || o.ecc < 2e-4 || size < 24) return;
        const r = kepler(b.mu, p.r, p.v, at).r,
          q = add(place(p.body, outer(p.body) ? p.t + at : p.t), r),
          x = sx(q),
          y = sy(q),
          m = Math.hypot(r[0], r[1]) || 1,
          ux = r[0] / m,
          uy = -r[1] / m,
          inner = clamp(m * k - Math.max(3, b.radius * k) - 1, 0, 7);
        if (!onCanvas(x, y) || m * k < 5) return;
        taken.push({ x: x - 5, y: y - 5, w: 10, h: 10 });
        jobs.push(() => cv.stroke([x - ux * inner, y - uy * inner, x + ux * 7, y + uy * 7], 2.4, mix(color, 0xffffff, 0.4)));
        labels.push({ x, y, gap: 10, text: `${name} ${km(R - b.radius)}`, color, rank: 7 });
      };
      tick(o.tAp, o.ap, 'Ap');
      tick(o.tPe, o.pe, 'Pe');
      if (end && (p.reason === 'impact' || p.reason === 'air' || p.reason === 'surface') && dt! <= stop && size > 24) {
        const x = sx(end),
          y = sy(end);
        if (onCanvas(x, y)) {
          taken.push({ x: x - 6, y: y - 6, w: 12, h: 12 });
          jobs.push(() => {
            for (const s of [1, -1]) cv.stroke([x - 5, y - 5 * s, x + 5, y + 5 * s], 2.2, WARN);
          });
          labels.push({
            x,
            y,
            gap: 10,
            text: `${p.reason === 'air' ? 'Air entry' : p.reason === 'impact' ? 'Impact' : 'Down without drag'}${when}`,
            color: WARN,
            rank: 6,
          });
        }
      }
    }
    if (own)
      for (const n of v.nodes) {
        const i = patches.findIndex((q) => n.ut >= q.t - 1e-6 && (q.end === null || n.ut <= q.end + 1e-6)),
          p = patches[i];
        // Without a visible path the mark would only hide the body beneath.
        if (!p || Math.max(sizes[i], sizes[i + 1] ?? 0) < 12) continue;
        const q = add(place(p.body, outer(p.body) ? n.ut : p.t), kepler(bodies[p.body].mu, p.r, p.v, n.ut - p.t).r),
          x = sx(q),
          y = sy(q);
        if (!onCanvas(x, y)) continue;
        taken.push({ x: x - 7, y: y - 7, w: 14, h: 14 });
        const c = place(p.body, outer(p.body) ? n.ut : p.t),
          near = Math.hypot(x - sx(c), y - sy(c)) < 11;
        if (near) jobs.push(() => cv.ring(x, y, 0, 2.2, NODE));
        else
          jobs.push(() => {
            const d = [x, y - 7, x + 7, y, x, y + 7, x - 7, y];
            cv.fill(d, BACK);
            cv.stroke(closed(d), 2, NODE);
          });
        labels.push({ x, y, gap: 11, text: `Node ${n.id}: ${group(n.dv, n.dv < 100 ? 1 : 0)} m/s`, color: NODE, rank: 8 });
      }
    if (!me && craft.length > 1) {
      const name = cut(ascii(v.name), 20);
      if (rows.length === 1) rows[0].text = `${name}: ${rows[0].text}`;
      else if (rows.length) legend.push({ text: name, color: TEXT, swatch: false });
    }
    legend.push(...rows);
  }
  for (const job of [...jobs, ...names]) job();

  // Vessels. Those that share a spot share a label.
  const spots: { x: number; y: number; label: Label; more: number; name: string }[] = [];
  for (const v of [...view.vessels].sort(
    (a, b) => Number(a === me) - Number(b === me) || Number(a.kind !== 'debris') - Number(b.kind !== 'debris'),
  )) {
    const c = now.get(v.body)!,
      q = add(c, v.r),
      x = sx(q),
      y = sy(q),
      color = tint.get(v.id) ?? DEBRIS;
    if (!onCanvas(x, y)) continue;
    if (v.kind === 'debris' && v !== me) {
      cv.ring(x, y, 0, 1.6, color);
      continue;
    }
    // An arrow would hide a body only a few pixels away.
    if (Math.hypot(x - sx(c), y - sy(c)) < 9) {
      cv.ring(x, y, 0, 3, BACK);
      cv.ring(x, y, 0, 2.2, color);
    } else if (v.kind === 'rock') {
      cv.ring(x, y, 0, 6, BACK);
      cv.ring(x, y, 0, 4.5, color);
    } else {
      const d = v.ground ? v.r : v.v,
        m = Math.hypot(d[0], d[1]),
        ux = m > 1e-3 ? d[0] / m : 0,
        uy = m > 1e-3 ? -d[1] / m : -1,
        at = (a: number, b: number): [number, number] => [x + ux * a - uy * b, y + uy * a + ux * b];
      const p = [...at(9, 0), ...at(-6, 6), ...at(-3, 0), ...at(-6, -6)];
      cv.stroke(closed(p), 4, BACK);
      cv.fill(p, color);
      cv.stroke(closed(p), 1, color);
    }
    taken.push({ x: x - 7, y: y - 7, w: 14, h: 14 });
    const name = cut(ascii(v.name), 20),
      near = v === me ? undefined : spots.find((s) => Math.hypot(s.x - x, s.y - y) < 5);
    if (near) {
      near.label.text = `${near.name} +${++near.more}`;
      continue;
    }
    const label = { x, y, gap: 12, text: name, color, rank: v === me ? 10 : 6 };
    labels.push(label);
    spots.push({ x, y, label, more: 0, name });
  }

  // Frame: title, path legend, scale bar, orientation.
  const title = `UT ${group(ut)} s   Focus: ${me ? `${cut(ascii(me.name), 20)} (${me.id}) at ${hub.name}` : hub.name}`,
    fixed: Rect[] = [{ x: 0, y: 0, w: textW(title, 2) + 14, h: 30 }];
  cv.text(12, 10, title, TEXT);
  const rows = legend.length > 9 ? [...legend.slice(0, 8), { text: `+${legend.length - 8} more`, color: DIM, swatch: false }] : legend;
  rows.forEach((l, i) => {
    const y = 38 + i * 19,
      w = textW(l.text, 2) + (l.swatch ? 24 : 0);
    cv.rect({ x: 8, y: y - 3, w: w + 8, h: 19 }, BACK, 0.7);
    if (l.swatch) cv.stroke([14, y + 7, 28, y + 7], 4, l.color);
    cv.text(l.swatch ? 36 : 12, y, l.text, l.color);
    fixed.push({ x: 8, y: y - 3, w: w + 8, h: 19 });
  });
  const bar = nice(200 / k),
    px = bar * k,
    tag = bar < 1000 ? `${bar} m` : `${group(bar / 1000)} km`;
  cv.rect({ x: 8, y: H - 44, w: Math.max(px, textW(tag, 2)) + 12, h: 40 }, BACK, 0.7);
  cv.stroke([13, H - 20, 13, H - 11, 13 + px, H - 11, 13 + px, H - 20], 2, TEXT);
  cv.text(13, H - 40, tag, TEXT);
  const note = 'seen from +Z: +X right, +Y up';
  cv.text(W - textW(note, 1) - 10, H - 14, note, DIM, 1);
  fixed.push(
    { x: 8, y: H - 44, w: Math.max(px, textW(tag, 2)) + 12, h: 40 },
    { x: W - textW(note, 1) - 14, y: H - 18, w: textW(note, 1) + 14, h: 18 },
  );
  placeLabels(
    cv,
    labels.filter((l) => onCanvas(l.x, l.y)),
    [...fixed, ...taken],
  );
  return cv.png();
}

// ---- Vessel -------------------------------------------------------------------------------

const CATEGORY: Record<string, Color> = {
  command: 0xeae6d8,
  tank: 0x9db4cc,
  engine: 0xc98352,
  booster: 0xcf5f55,
  structure: 0x8a949f,
  aero: 0x58aaa2,
  thermal: 0xa06a48,
  recovery: 0xf2a541,
  landing: 0xb7c25e,
  power: 0x5b8cf0,
  control: 0xb08be0,
  comms: 0xd9b8ea,
  science: 0x62d184,
  docking: 0xe07ab8,
  industry: 0xc0a04a,
};
const FIRE = 0xff8c2e,
  NEXT = 0xffe44d;
/** Outline points [x, z] in the part frame, metres: x from the axis, or outwards from the hull for side parts; z towards the nose. */
type Shape = { pts: [number, number][]; /** Half-thickness across the picture plane for side parts. */ t: number; dark?: boolean };

const box = (x0: number, x1: number, z0: number, z1: number, t: number): Shape => ({
  pts: [
    [x0, z0],
    [x1, z0],
    [x1, z1],
    [x0, z1],
  ],
  t,
});
const bar = (a: [number, number], b: [number, number], w: number): Shape => {
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]),
    nx = ((-(b[1] - a[1]) / L) * w) / 2,
    nz = (((b[0] - a[0]) / L) * w) / 2;
  return {
    pts: [
      [a[0] + nx, a[1] + nz],
      [b[0] + nx, b[1] + nz],
      [b[0] - nx, b[1] - nz],
      [a[0] - nx, a[1] - nz],
    ],
    t: w / 2,
  };
};
/** Mirrors a [radius, z] profile about the axis. */
const turned = (p: [number, number][], dark = false): Shape => ({
  pts: [...p, ...p.map(([x, z]): [number, number] => [-x, z]).reverse()],
  t: 0,
  dark,
});

function shapes(p: PartView): Shape[] {
  const r = p.d / 2,
    h = p.h,
    open = p.dep === 1 || p.dep === 2;
  if (p.radial)
    switch (p.cat) {
      case 'aero':
        return [
          {
            pts: [
              [-r, h / 2],
              [r, -h * 0.1],
              [r, -h / 2],
              [-r, -h / 2],
            ],
            t: 0.04,
          },
        ];
      case 'engine':
      case 'booster':
        return [
          {
            pts: [
              [-r * 0.6, h / 2],
              [r * 0.4, h / 2],
              [r * 0.4, 0],
              [-r * 0.6, 0],
            ],
            t: r * 0.5,
          },
          {
            pts: [
              [-r * 0.3, 0],
              [r * 0.3, 0],
              [r * 0.75, -h / 2],
              [-r * 0.75, -h / 2],
            ],
            t: r * 0.7,
            dark: true,
          },
        ];
      case 'landing': {
        if (p.def.startsWith('wheel'))
          return [
            {
              pts: Array.from({ length: 16 }, (_, i): [number, number] => [r * Math.cos((i * TAU) / 16), r * Math.sin((i * TAU) / 16)]),
              t: r * 0.4,
              dark: true,
            },
          ];
        const w = Math.max(0.07, p.d * 0.28),
          foot: [number, number] = [h * 0.33, -h * 0.95 + w / 2];
        return open
          ? [
              bar([-r, -h * 0.25], [foot[0] * 0.55, -h * 0.5], w * 0.7),
              bar([-r, h * 0.3], foot, w),
              box(foot[0] - w * 1.8, foot[0] + w * 1.8, -h * 0.95, -h * 0.95 + w, w * 1.8),
            ]
          : [box(-r, -r + w, -h / 2, h / 2, w / 2), box(-r, -r + w * 1.8, -h / 2, -h / 2 + w, w)];
      }
      case 'power': {
        if (p.def === 'solar-s') return [box(-r, -r + 0.05, -h / 2, h / 2, r)];
        if (p.def.startsWith('solar'))
          return open
            ? [bar([-r, 0], [h * 2.4 - r, 0], 0.08), box(-r + h * 0.15, h * 2.4 - r, -h * 0.31, h * 0.31, 0.03)]
            : [box(-r, 0, -h / 2, h / 2, r)];
        return [box(-r, r, -h / 2, h / 2, r)];
      }
      case 'comms': {
        if (p.h > p.d * 2.5) return [box(-0.04, 0.04, -h / 2, h / 2, 0.04)];
        const R = r * (open ? 1.3 : 0.8);
        return [
          bar([-r, 0], [-r * 0.3, 0], 0.08),
          {
            pts: [
              [-r * 0.4, 0],
              [r * 0.2, R],
              [r * 0.2, -R],
            ],
            t: R * 0.5,
          },
        ];
      }
      default:
        return [box(-r, r, -h / 2, h / 2, r * 0.8)];
    }
  if (p.def === 'rock')
    return [
      turned(
        [1, 5, 9, 13, 17, 21, 25, 29].map((a, i): [number, number] => {
          const s = [1, 0.9, 1, 0.86, 1, 0.93, 0.97, 1][i];
          return [r * s * Math.sin((a * Math.PI) / 30), (h / 2) * s * Math.cos((a * Math.PI) / 30)];
        }),
      ),
    ];
  const top = r * Math.sqrt(clamp(p.blunt, 0, 1));
  switch (p.cat) {
    case 'engine': {
      const m = Math.min(h * 0.35, 0.6);
      return [
        turned([
          [r * 0.96, h / 2],
          [r * 0.7, h / 2 - m * 0.6],
          [r * 0.4, h / 2 - m],
        ]),
        turned(
          [
            [r * 0.3, h / 2 - m],
            [r * 0.58, -h * 0.1],
            [r * 0.74, -h * 0.35],
            [r * 0.8, -h / 2],
          ],
          true,
        ),
      ];
    }
    case 'booster': {
      const n = Math.min(h * 0.14, r * 1.1);
      return [
        turned(
          [
            [r * 0.35, -h / 2 + n],
            [r * 0.68, -h / 2],
          ],
          true,
        ),
        turned([
          [r, h / 2],
          [r, -h / 2 + n],
        ]),
      ];
    }
    case 'aero':
      return [
        turned(Array.from({ length: 13 }, (_, i): [number, number] => [r * (1 - (1 - i / 12) ** 1.7) ** 0.75, h / 2 - (h * i) / 12])),
      ];
    case 'thermal':
      return [
        turned([
          [r, h / 2],
          [r, h * 0.1],
          [r * 0.9, -h * 0.25],
          [r * 0.6, -h / 2],
        ]),
      ];
    case 'docking':
      return [
        turned([
          [r * 0.82, h / 2],
          [r, -h / 2],
        ]),
      ];
    default:
      return [
        turned([
          [top, h / 2],
          [r, -h / 2],
        ]),
      ];
  }
}

/** Convex hull, for the outline of a turned slab. */
function hull(p: [number, number][]): [number, number][] {
  p.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (l: [number, number][]): [number, number][] => {
    const o: [number, number][] = [];
    for (const q of l) {
      while (o.length > 1) {
        const [a, b] = [o[o.length - 2], o[o.length - 1]];
        if ((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]) > 0) break;
        o.pop();
      }
      o.push(q);
    }
    o.pop();
    return o;
  };
  return [...half(p), ...half([...p].reverse())];
}
/** Part outlines in the vessel's X-Z plane, metres. */
const project = (p: PartView): { pts: [number, number][]; dark: boolean }[] =>
  shapes(p).map(({ pts, t, dark = false }) => {
    if (!p.radial) return { pts: pts.map(([x, z]): [number, number] => [p.pos[0] + x, p.pos[2] + z * p.dir]), dark };
    const c = Math.cos(p.az),
      s = Math.sin(p.az) * t;
    return {
      pts: hull(
        pts.flatMap(([x, z]): [number, number][] => [
          [p.pos[0] + x * c + s, p.pos[2] + z * p.dir],
          [p.pos[0] + x * c - s, p.pos[2] + z * p.dir],
        ]),
      ),
      dark,
    };
  });

/** Moves wanted positions apart to at least `gap`, keeping their order and staying close to where they were, within lo..hi. */
function spread(want: number[], gap: number, lo: number, hi: number): number[] {
  const blocks: { sum: number; n: number }[] = [];
  want.forEach((y) => {
    let b = { sum: y, n: 1 };
    for (let a = blocks.at(-1); a && a.sum / a.n + a.n * gap > b.sum / b.n; a = blocks.at(-1)) {
      blocks.pop();
      b = { sum: a.sum + b.sum - a.n * gap * b.n, n: a.n + b.n };
    }
    blocks.push(b);
  });
  const out = blocks.flatMap((b) => Array.from({ length: b.n }, (_, i) => b.sum / b.n + i * gap));
  for (let i = 0; i < out.length; i++) out[i] = Math.max(out[i], lo + i * gap);
  for (let i = out.length - 1, k = 0; i >= 0; i--, k++) out[i] = Math.min(out[i], hi - k * gap);
  return out;
}

/** Copies made by symmetry carry the same id with #1, #2, ... */
const stem = (id: string): string => id.replace(/#\d+(?=$|\D)/, '');
function tally(ids: string[]): string[] {
  const n = new Map<string, string[]>();
  for (const id of ids) {
    const k = stem(id),
      l = n.get(k);
    if (l) l.push(id);
    else n.set(k, [id]);
  }
  return [...n].map(([k, l]) => ascii(l.length > 1 ? `${k} x${l.length}` : l[0]));
}
function list(head: string, ids: string[]): string {
  const names = tally(ids),
    room = 72;
  let s = head + names[0],
    i = 1;
  for (; i < names.length && s.length + names[i].length + 12 < room; i++) s += `, ${names[i]}`;
  return cut(i < names.length ? `${s}, +${names.length - i} more` : s, room);
}

/** Side elevation of a vessel: nose up, +X right, seen from -Y. */
export function renderVessel(v: VesselView): Buffer {
  const cv = new Canvas(),
    drawn = v.parts.map((p) => ({ p, polys: project(p) })),
    next = new Set(v.stages[0]);
  let x0 = Infinity,
    x1 = -Infinity,
    z0 = Infinity,
    z1 = -Infinity;
  for (const { polys } of drawn)
    for (const { pts } of polys)
      for (const [x, z] of pts) {
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
        z0 = Math.min(z0, z);
        z1 = Math.max(z1, z);
      }
  const top = 74,
    bottom = H - 76,
    k = Math.min((bottom - top) / (z1 - z0), 400 / (x1 - x0), 150),
    cx = W / 2 + 20,
    mx = (x0 + x1) / 2,
    mz = (z0 + z1) / 2,
    cy = (top + bottom) / 2;
  const sx = (x: number): number => cx + (x - mx) * k,
    sy = (z: number): number => cy - (z - mz) * k,
    flat = (pts: [number, number][]): Path => pts.flatMap(([x, z]) => [sx(x), sy(z)]);

  // Height scale from the lowest point.
  const step = nice(((z1 - z0) / 4) * 1.01),
    rail = 62;
  cv.stroke([rail, sy(z0), rail, sy(z1)], 1.5, DIM);
  for (let i = 0; i * step <= (z1 - z0) * 1.0001; i++) {
    const y = sy(z0 + i * step),
      tag = `${+(i * step).toFixed(2)}${i ? '' : ' m'}`;
    cv.stroke([rail, y, W - 20, y], 1, DIM, 0.13);
    cv.stroke([rail - 5, y, rail + 5, y], 1.5, DIM);
    cv.text(rail - 9 - textW(tag, 2), y - 7, tag, DIM);
  }

  // Far side first; within a plane, the stack before what hangs on it.
  drawn.sort((a, b) => Math.round((b.p.pos[1] - a.p.pos[1]) * 100) || Number(a.p.radial) - Number(b.p.radial));
  const lit = (p: PartView): boolean => p.on && (p.cat === 'engine' || p.cat === 'booster');
  for (const { p } of drawn)
    if (lit(p) && (p.cat === 'booster' || v.throttle > 0)) {
      const r = p.d * 0.4 * k,
        x = sx(p.pos[0]),
        y = sy(p.pos[2] - (p.dir * p.h) / 2),
        L = p.dir * Math.min(30, r * 3) * (p.cat === 'booster' ? 1 : 0.4 + 0.6 * v.throttle);
      cv.fill([x - r, y, x + r, y, x, y + L], FIRE, 0.75);
      cv.fill([x - r * 0.5, y, x + r * 0.5, y, x, y + L * 0.6], 0xfff0b0, 0.9);
    }
  for (const { p, polys } of drawn) {
    const base = CATEGORY[p.cat] ?? 0xb0b8c0,
      on = lit(p),
      hot = next.has(p.id);
    for (const { pts, dark } of polys) {
      const path = flat(pts);
      cv.fill(path, mix(on ? FIRE : base, BACK, dark ? (on ? 0.2 : 0.45) : on ? 0 : 0.12));
      // A highlight left of the axis makes bodies of revolution read as round.
      if (!p.radial && !dark)
        cv.fill(
          flat(pts.map(([x, z]) => [p.pos[0] + (x - p.pos[0]) * 0.22 - p.d * 0.2 * Math.min(1, Math.abs(x - p.pos[0]) / (p.d / 2)), z])),
          0xffffff,
          0.22,
        );
      if (hot) cv.stroke(closed(path), 5, BACK, 0.8);
      cv.stroke(closed(path), hot ? 2.6 : 1.3, hot ? NEXT : on ? 0xffd0a0 : mix(base, BACK, 0.75));
    }
  }

  // Labels in two columns, one per group of symmetric copies.
  const groups = new Map<string, PartView[]>();
  for (const p of v.parts) {
    const key = `${stem(p.id)}|${p.def}`,
      l = groups.get(key);
    if (l) l.push(p);
    else groups.set(key, [p]);
  }
  interface Item {
    x: number;
    y: number;
    half: number;
    text: string;
    color: Color;
  }
  const sides: Item[][] = [[], []],
    free: Item[] = [];
  for (const l of groups.values()) {
    const a = l[0],
      fault = l.find((p) => p.fault)?.fault,
      note = fault ? ` ${fault}` : a.cat === 'recovery' ? ['', ' half', ' open', ' cut'][a.dep] : '',
      text = cut(ascii(l.length > 1 ? stem(a.id) : a.id), 15) + (l.length > 1 ? ` x${l.length}` : '') + note,
      color = fault ? WARN : l.some((p) => next.has(p.id)) ? NEXT : l.some(lit) ? FIRE : mix(CATEGORY[a.cat] ?? 0xb0b8c0, 0xffffff, 0.2);
    // The copy farthest out, nearest the viewer when equal, is the one seen best.
    const widest = (s: number): PartView =>
      l.reduce((m, p) => ((Math.round((p.pos[0] - m.pos[0]) * s * 100) || m.pos[1] - p.pos[1]) > 0 ? p : m));
    const right = widest(1),
      left = widest(-1),
      item = (p: PartView): Item => {
        if (!p.radial) return { x: sx(p.pos[0]), y: sy(p.pos[2]), half: p.d * (p.cat === 'engine' ? 0.15 : 0.3) * k, text, color };
        // Side parts rarely fill their bulk, so point at the middle of a drawn piece.
        const { pts } = project(p).at(p.cat === 'landing' ? 0 : -1)!,
          xs = pts.map((q) => q[0]),
          zs = pts.map((q) => q[1]);
        return { x: sx((Math.min(...xs) + Math.max(...xs)) / 2), y: sy((Math.min(...zs) + Math.max(...zs)) / 2), half: 0, text, color };
      };
    if (right.pos[0] > 0.05 && left.pos[0] > 0.05) sides[1].push(item(right));
    else if (right.pos[0] < -0.05 && left.pos[0] < -0.05) sides[0].push(item(left));
    else {
      const r = item(right);
      free.push({ ...r, x: Math.abs(r.x - sx(0)) });
    }
  }
  free.push({ x: 0, y: sy(v.com[2]), half: 0, text: 'CoM', color: 0xffffff });
  // Symmetric and central parts go to the emptier column, top down, so neighbours alternate.
  for (const f of free.sort((a, b) => a.y - b.y)) {
    const s = sides[0].length < sides[1].length ? 0 : 1;
    sides[s].push({ ...f, x: sx(0) + (s ? f.x : -f.x) });
  }
  const com = { x: sx(v.com[0]), y: sy(v.com[2]) };
  sides.forEach((items, s) => {
    const dir = s ? 1 : -1,
      edge = s ? Math.max(sx(x1), cx + 40) + 34 : Math.min(sx(x0), cx - 40) - 34,
      small = items.length * 18 > bottom - top + 20,
      size = small ? 1 : 2,
      gap = small ? 10 : 18,
      room = Math.floor((bottom - top + 20) / gap);
    items.sort((a, b) => a.y - b.y || (a.text < b.text ? -1 : 1));
    if (items.length > room)
      items.splice(room - 1, Infinity, { x: NaN, y: bottom, half: 0, text: `+${items.length - room + 1} more`, color: DIM });
    const ys = spread(
      items.map((i) => i.y),
      gap,
      top - 2,
      bottom + 8,
    );
    items.forEach((i, n) => {
      const y = ys[n],
        ax = i.x + dir * i.half;
      if (Number.isFinite(ax)) {
        const path = [edge, y, edge - dir * 14, y, ax, i.y];
        cv.stroke(path, 2.6, BACK, 0.6);
        cv.stroke(path, 1, i.color, 0.85);
        cv.ring(ax, i.y, 0, 2.6, BACK);
        cv.ring(ax, i.y, 0, 1.8, i.color);
      }
      cv.text(s ? edge + 5 : edge - 5 - textW(i.text, size), y - 3.5 * size, i.text, i.color, size);
    });
  });

  // Centre of mass: the usual quartered disc.
  cv.ring(com.x, com.y, 0, 9.5, 0x000000);
  cv.ring(com.x, com.y, 0, 8, 0xffffff);
  for (const s of [1, -1]) {
    const p = [com.x, com.y];
    for (let i = 0; i <= 8; i++) p.push(com.x + s * 8 * Math.cos((i * TAU) / 32), com.y - s * 8 * Math.sin((i * TAU) / 32));
    cv.fill(p, 0x000000);
  }

  cv.text(
    12,
    10,
    `${cut(ascii(v.name), 22)} (${v.id})  ${(z1 - z0).toFixed(1)} m tall, ${(x1 - x0).toFixed(1)} m wide, ${v.parts.length} part${v.parts.length === 1 ? '' : 's'}`,
    TEXT,
  );
  if (v.stages[0]?.length) cv.text(12, 31, list('Next stage: ', v.stages[0]), NEXT);
  else cv.text(12, 31, 'No stages left', DIM);
  const burning = v.parts.filter(lit).map((p) => p.id);
  if (burning.length) cv.text(12, 51, list(`Ignited, throttle ${Math.round(v.throttle * 100)}%: `, burning), FIRE);

  // Colour key.
  let x = 12,
    y = H - 42;
  for (const c of Object.keys(CATEGORY))
    if (v.parts.some((p) => p.cat === c)) {
      const w = textW(c, 2) + 18;
      if (x + w > W - 8) {
        x = 12;
        y += 20;
      }
      cv.rect({ x, y: y + 1, w: 12, h: 12 }, mix(CATEGORY[c], BACK, 0.12));
      cv.text(x + 18, y, c, DIM);
      x += w + 18;
    }
  return cv.png();
}
