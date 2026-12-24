import * as THREE from 'three';
import type { V3 } from '../src/core/vec.ts';

export type Focus = { kind: 'body' | 'vessel'; id: string };
export interface Mark {
  /** Position relative to the view origin. */ rel: V3;
  label?: string;
  sub?: string;
  color: string;
  shape: 'dot' | 'ring' | 'craft' | 'rock' | 'up' | 'down' | 'node' | 'cross' | 'none';
  /** Higher values keep their label when space is short. */ rank: number;
  pick?: Focus;
  dim?: boolean;
  /** Pixels the label is pushed right of the anchor. */ gap?: number;
}
interface Placed {
  x: number;
  y: number;
  pick: Focus;
}

/** Markers and labels painted on a 2D canvas above the scene. */
export class Overlay {
  readonly canvas: HTMLCanvasElement;
  private readonly g: CanvasRenderingContext2D;
  private marks: Mark[] = [];
  private hits: Placed[] = [];
  private w = 1;
  private h = 1;
  hover: Focus | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.g = canvas.getContext('2d')!;
  }
  resize(w: number, h: number, dpr: number): void {
    this.w = w;
    this.h = h;
    this.canvas.width = w * dpr;
    this.canvas.height = h * dpr;
    this.g.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  add(m: Mark): void {
    this.marks.push(m);
  }
  pickAt(x: number, y: number): Focus | null {
    let best: Placed | null = null,
      d = 18;
    for (const h of this.hits) {
      const k = Math.hypot(h.x - x, h.y - y);
      if (k < d) {
        d = k;
        best = h;
      }
    }
    return best?.pick ?? null;
  }

  draw(cam: THREE.PerspectiveCamera): void {
    const { g, w, h } = this,
      v = new THREE.Vector3(),
      boxes: [number, number, number, number][] = [];
    g.clearRect(0, 0, w, h);
    g.textBaseline = 'middle';
    this.hits = [];
    this.marks.sort((a, b) => b.rank - a.rank);
    for (const m of this.marks) {
      v.set(...m.rel).applyMatrix4(cam.matrixWorldInverse);
      if (v.z >= 0) continue;
      v.applyMatrix4(cam.projectionMatrix);
      const x = (v.x * 0.5 + 0.5) * w,
        y = (0.5 - v.y * 0.5) * h;
      if (x < -20 || y < -20 || x > w + 20 || y > h + 20) continue;
      if (m.pick) this.hits.push({ x, y, pick: m.pick });
      const hot = m.pick && this.hover && m.pick.id === this.hover.id;
      g.globalAlpha = m.dim && !hot ? 0.45 : 1;
      g.strokeStyle = g.fillStyle = m.color;
      g.lineWidth = 1.5;
      this.glyph(m.shape, x, y);
      if (hot) {
        g.beginPath();
        g.arc(x, y, 9, 0, 7);
        g.stroke();
      }
      if (!m.label) continue;
      g.font = '600 11px ui-sans-serif, system-ui, "Segoe UI", sans-serif';
      const lw = Math.max(g.measureText(m.label).width, m.sub ? g.measureText(m.sub).width : 0),
        lh = m.sub ? 27 : 14,
        gap = m.gap ?? 10;
      // Try right, left, below and above the anchor before giving up on the label.
      const spots: [number, number][] = [
        [x + gap, y - lh / 2],
        [x - gap - lw, y - lh / 2],
        [x - lw / 2, y + gap],
        [x - lw / 2, y - gap - lh],
      ];
      const spot = spots.find(
        ([a, b]) =>
          a > 2 && b > 2 && a + lw < w - 2 && b + lh < h - 2 && !boxes.some((q) => a < q[2] && a + lw > q[0] && b < q[3] && b + lh > q[1]),
      );
      if (!spot) continue;
      const [a, b] = spot;
      boxes.push([a - 2, b - 1, a + lw + 2, b + lh + 1], [x - 5, y - 5, x + 5, y + 5]);
      if (m.pick) this.hits.push({ x: a + lw / 2, y: b + 7, pick: m.pick });
      g.lineWidth = 3;
      g.strokeStyle = 'rgba(5,8,12,.8)';
      g.strokeText(m.label, a, b + 7);
      g.fillText(m.label, a, b + 7);
      if (m.sub) {
        g.font = '11px ui-sans-serif, system-ui, "Segoe UI", sans-serif';
        g.fillStyle = '#aab6c2';
        g.strokeText(m.sub, a, b + 20);
        g.fillText(m.sub, a, b + 20);
      }
    }
    g.globalAlpha = 1;
    this.marks = [];
  }
  private glyph(s: Mark['shape'], x: number, y: number): void {
    const g = this.g;
    g.beginPath();
    switch (s) {
      case 'dot':
        g.arc(x, y, 3, 0, 7);
        g.fill();
        break;
      case 'ring':
        g.arc(x, y, 6, 0, 7);
        g.stroke();
        break;
      case 'craft':
        g.moveTo(x, y - 6);
        g.lineTo(x + 5, y + 5);
        g.lineTo(x, y + 2);
        g.lineTo(x - 5, y + 5);
        g.closePath();
        g.fill();
        break;
      case 'rock':
        g.moveTo(x - 6, y - 1);
        g.lineTo(x - 2, y - 6);
        g.lineTo(x + 4, y - 5);
        g.lineTo(x + 6, y + 1);
        g.lineTo(x + 2, y + 6);
        g.lineTo(x - 4, y + 4);
        g.closePath();
        g.fill();
        break;
      case 'up':
        g.moveTo(x, y - 6);
        g.lineTo(x + 5, y + 3);
        g.lineTo(x - 5, y + 3);
        g.closePath();
        g.stroke();
        break;
      case 'down':
        g.moveTo(x, y + 6);
        g.lineTo(x + 5, y - 3);
        g.lineTo(x - 5, y - 3);
        g.closePath();
        g.stroke();
        break;
      case 'node':
        g.moveTo(x, y - 6);
        g.lineTo(x + 6, y);
        g.lineTo(x, y + 6);
        g.lineTo(x - 6, y);
        g.closePath();
        g.stroke();
        g.beginPath();
        g.arc(x, y, 1.6, 0, 7);
        g.fill();
        break;
      case 'cross':
        g.moveTo(x - 4, y - 4);
        g.lineTo(x + 4, y + 4);
        g.moveTo(x + 4, y - 4);
        g.lineTo(x - 4, y + 4);
        g.stroke();
        break;
    }
  }
}
