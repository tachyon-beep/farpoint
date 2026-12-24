import * as THREE from 'three';
import { type V3, add, clamp, cross, dot, len, madd, norm, perp, scale } from '../src/core/vec.ts';

/** Orbit camera around the scene origin. `up` and `ref` are supplied by the view each frame. */
export class OrbitCam {
  yaw: number;
  pitch: number;
  dist: number;
  goal: number;
  min: number;
  max: number;
  readonly cam = new THREE.PerspectiveCamera(50, 1, 0.1, 1e13);
  pos: V3 = [0, 0, 1];
  /** Extra pitch added by the view, on top of what the user chose. */
  tilt = 0;
  private ref: V3 = [0, 1, 0];

  constructor(o: { yaw: number; pitch: number; dist: number; min: number; max: number }) {
    this.yaw = o.yaw;
    this.pitch = o.pitch;
    this.dist = this.goal = o.dist;
    this.min = o.min;
    this.max = o.max;
  }
  /** Sets the direction the camera looks along at yaw 0. */
  setRef(ref: V3): void {
    this.ref = ref;
  }
  drag(dx: number, dy: number): void {
    this.yaw -= dx * 0.006;
    this.pitch = clamp(this.pitch + dy * 0.006, -1.53, 1.53);
  }
  zoom(delta: number): void {
    this.goal = clamp(this.goal * Math.exp(delta * 0.0014), this.min, this.max);
  }
  jump(dist: number): void {
    this.dist = this.goal = clamp(dist, this.min, this.max);
  }

  update(up: V3, dt: number, aspect: number, floor?: (p: V3) => number): void {
    this.dist *= Math.pow(this.goal / this.dist, 1 - Math.exp(-dt * 12));
    // Carry the reference direction along as the local vertical turns.
    let f = madd(this.ref, up, -dot(this.ref, up));
    f = len(f) < 1e-3 ? perp(up) : norm(f);
    this.ref = f;
    const pitch = clamp(this.pitch + this.tilt, -1.53, 1.53),
      right = cross(f, up),
      fwd = add(scale(f, Math.cos(this.yaw)), scale(right, -Math.sin(this.yaw)));
    let p = add(scale(fwd, -this.dist * Math.cos(pitch)), scale(up, this.dist * Math.sin(pitch)));
    const lift = floor ? floor(p) : 0;
    if (lift > 0) p = madd(p, up, lift);
    this.pos = p;
    const c = this.cam;
    c.aspect = aspect;
    c.near = Math.max(0.05, this.dist * 1e-3);
    c.updateProjectionMatrix();
    c.up.set(...up);
    c.position.set(...p);
    c.lookAt(0, 0, 0);
    c.updateMatrixWorld();
  }
}
