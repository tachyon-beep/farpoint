import * as THREE from 'three';
import { type V3, type Quat, add, clamp, cross, dot, len, madd, norm, qconj, qrot, scale, sub } from '../src/core/vec.ts';
import {
  type Body,
  type System,
  air,
  bodyAbs,
  LAUNCH_SITE,
  latLonDir,
  rotAngle,
  spin,
  surfaceHeight,
  toFixed,
  toInertial,
} from '../src/core/bodies.ts';
import type { PartView, VesselView } from '../src/server/contract.ts';
import { OrbitCam } from './camera.ts';
import { Craft } from './craft.ts';
import { Air, Globe, Ground, lightAt } from './planet.ts';
import { fmtDist } from './format.ts';
import { DEBRIS, ROCK } from './map.ts';
import type { Overlay } from './overlay.ts';
import type { Pose, Store } from './store.ts';

const step = (a: number, b: number, x: number): number => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
/** Draw order: planets, then air over them, then hardware. */
const Order = { Body: 1, Ground: 2, Air: 3, Craft: 5 };

/** Concrete apron and service tower at the launch site. The apron shares the ground's shading so it takes the vessel's shadow. */
function buildPad(ground: THREE.ShaderMaterial): THREE.Group {
  const apron = new THREE.ShaderMaterial({
    vertexShader: ground.vertexShader,
    fragmentShader: ground.fragmentShader,
    uniforms: { ...ground.uniforms, uTile: { value: new THREE.Vector3(1000, 1000, 1000) }, uTexel: { value: 0 } },
  });
  const paved = (q: THREE.BufferGeometry, c: number): THREE.Mesh => {
    const k = new THREE.Color(c),
      n = q.attributes.position.count,
      a = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) a.set([k.r, k.g, k.b, 0], i * 4);
    q.setAttribute('tint', new THREE.BufferAttribute(a, 4));
    const m = new THREE.Mesh(q, apron);
    m.renderOrder = Order.Ground;
    return m;
  };
  const g = new THREE.Group(),
    std = (c: number): THREE.MeshStandardMaterial => new THREE.MeshStandardMaterial({ color: c, roughness: 0.85, metalness: 0.1 });
  const disc = (r: number, z: number, c: number): void => {
    const q = new THREE.CylinderGeometry(r, r, 0.5, 48);
    q.rotateX(Math.PI / 2);
    const m = paved(q, c);
    m.position.z = z - 0.25;
    g.add(m);
  };
  disc(46, 0.02, 0x6d7074);
  disc(15, 0.05, 0x4b4e52);
  const road = paved(new THREE.BoxGeometry(12, 260, 0.5), 0x5c5f63);
  road.position.set(0, -170, -0.21);
  g.add(road);
  const steel = std(0xb14a34),
    H = 44,
    w = 2.2,
    tower = new THREE.Group();
  for (const [x, y] of [
    [-w, -w],
    [-w, w],
    [w, -w],
    [w, w],
  ]) {
    const c = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.35, H), steel);
    c.position.set(x, y, H / 2);
    tower.add(c);
  }
  for (let z = 4; z <= H; z += 4) {
    for (const s of [-w, w]) {
      const a = new THREE.Mesh(new THREE.BoxGeometry(2 * w, 0.2, 0.2), steel),
        b = new THREE.Mesh(new THREE.BoxGeometry(0.2, 2 * w, 0.2), steel);
      a.position.set(0, s, z);
      b.position.set(s, 0, z);
      tower.add(a, b);
    }
    const d = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.16, 5.6), steel);
    d.position.set(w, 0, z - 2);
    d.rotation.x = (z % 8 ? 1 : -1) * 0.83;
    tower.add(d);
  }
  tower.position.set(-13, 6, 0);
  g.add(tower);
  return g;
}

export class FlightView {
  readonly scene = new THREE.Scene();
  readonly cam = new OrbitCam({ yaw: 0.45, pitch: 0.12, dist: 40, min: 3, max: 4e6 });
  private globes = new Map<string, Globe>();
  private readonly crafts = new Map<string, Craft>();
  private readonly ground = new Ground();
  private readonly air = new Air();
  private readonly pad = buildPad(this.ground.mat);
  private readonly sunLight = new THREE.DirectionalLight(0xffffff, 3);
  private readonly fill = new THREE.HemisphereLight(0xffffff, 0x404040, 1);
  private readonly glow: THREE.Sprite;
  private readonly stars: THREE.Points;
  private sys: System | null = null;
  private framed = '';

  constructor(stars: THREE.Points) {
    this.stars = stars;
    const c = document.createElement('canvas');
    c.width = c.height = 256;
    const g = c.getContext('2d')!,
      q = g.createRadialGradient(128, 128, 0, 128, 128, 128);
    q.addColorStop(0, 'rgba(255,250,235,1)');
    q.addColorStop(0.07, 'rgba(255,240,205,.9)');
    q.addColorStop(0.16, 'rgba(255,215,150,.28)');
    q.addColorStop(0.45, 'rgba(255,190,120,.06)');
    q.addColorStop(1, 'rgba(255,180,110,0)');
    g.fillStyle = q;
    g.fillRect(0, 0, 256, 256);
    this.glow = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }),
    );
    this.ground.mesh.renderOrder = Order.Ground;
    this.air.mesh.renderOrder = Order.Air;
    this.pad.visible = false;
    this.pad.traverse((o) => {
      o.renderOrder ||= Order.Craft;
    });
    this.scene.add(stars, this.ground.mesh, this.air.mesh, this.pad, this.sunLight, this.sunLight.target, this.fill, this.glow);
  }

  reset(sys: System): void {
    for (const g of this.globes.values()) {
      g.mesh.removeFromParent();
      g.dispose();
    }
    for (const c of this.crafts.values()) c.dispose();
    this.globes.clear();
    this.crafts.clear();
    this.sys = sys;
    this.framed = '';
    for (const id of sys.order) {
      const g = new Globe(sys.bodies[id]);
      g.mesh.renderOrder = Order.Body;
      this.globes.set(id, g);
      this.scene.add(g.mesh);
    }
  }

  /** `focus` is the vessel the camera follows; without one the camera watches the launch pad. */
  update(
    t: number,
    dt: number,
    aspect: number,
    height: number,
    poses: Pose[],
    store: Store,
    focus: string | null,
    over: Overlay,
    clock: number,
  ): void {
    const sys = this.sys!,
      me = poses.find((p) => p.id === focus),
      body = sys.bodies[me?.body ?? sys.home];
    const padDir = latLonDir(LAUNCH_SITE.lat, LAUNCH_SITE.lon),
      r = me?.r ?? toInertial(body, scale(padDir, body.radius + LAUNCH_SITE.alt + 8), t);
    const base = bodyAbs(sys, body.id, t).r,
      here = add(base, r),
      up = norm(r),
      alt = len(r) - body.radius,
      isStar = body.kind === 'star';
    const sun = isStar ? scale(up, -1) : scale(norm(here), -1);

    // Vessels within visual range.
    const near = poses.filter((p) => p.body === body.id && len(sub(p.r, r)) < 5e4),
      seen = new Set<string>();
    let main: Craft | null = null,
      mainView: VesselView | null = null;
    for (const p of near) {
      const s = store.viewAt(p.id, t);
      if (!s) continue;
      seen.add(p.id);
      let c = this.crafts.get(p.id);
      if (!c) {
        c = new Craft();
        this.crafts.set(p.id, c);
        this.scene.add(c.group);
      }
      c.sync(s.view);
      c.group.position.set(...sub(p.r, r));
      c.group.quaternion.set(...p.q);
      this.animate(c, s.view, p, body, clock);
      if (p === me) {
        main = c;
        mainView = s.view;
      }
    }
    for (const [id, c] of this.crafts)
      if (!seen.has(id)) {
        c.dispose();
        this.crafts.delete(id);
      }

    // First sight of a vessel: look north past it and frame its length.
    const key = me?.id ?? 'pad';
    if (key !== this.framed && (!me || main)) {
      this.framed = key;
      const e: V3 = norm([-up[1], up[0], 1e-9]);
      this.cam.setRef(cross(up, e));
      this.cam.jump(main ? main.span * 1.9 + 6 : 90);
    }
    this.cam.min = main ? Math.max(2, main.radius * 2.2) : 10;
    // The horizon drops with altitude; follow it so the planet stays in the picture.
    this.cam.tilt = Math.min(0.4, 0.5 * Math.acos(body.radius / (body.radius + Math.max(0, alt))));
    this.cam.update(up, dt, aspect, (p) => {
      const w = add(r, p),
        d = norm(toFixed(body, w, t));
      return body.surface && alt < body.relief * 2 + 2e4 ? body.radius + surfaceHeight(body, d) + 1.2 - len(w) : 0;
    });
    const eye = add(r, this.cam.pos),
      camAlt = len(eye) - body.radius,
      camera = this.cam.cam;

    // Bodies. The home globe sinks slightly under the detailed ground.
    const detailed = body.surface && camAlt < body.radius * 0.45,
      px = height / 2 / Math.tan((camera.fov * Math.PI) / 360);
    for (const id of sys.order) {
      const b = sys.bodies[id],
        g = this.globes.get(id)!,
        pos = id === body.id ? base : bodyAbs(sys, id, t).r,
        rel = id === body.id ? scale(r, -1) : sub(pos, here),
        size = (b.radius / len(rel)) * px;
      g.mesh.visible = size > 0.6 && !(id === body.id && detailed);
      if (g.mesh.visible || id === body.id) g.place(rel, t, isStar && id === body.id ? [1, 0, 0] : scale(norm(pos), -1), size > 28);
      if (id === body.id) g.mat.uniforms.uRim.value = 0;
      else if (b.atm) g.mat.uniforms.uRim.value = 1;
      if (!g.mesh.visible && id !== body.id && size > 0.02 && b.parent)
        over.add({ rel, label: size > 0.15 ? b.name : undefined, color: '#93a1af', shape: 'dot', rank: 1, dim: true });
      if (b.kind === 'star') {
        this.glow.visible = id !== body.id;
        this.glow.position.set(...rel);
        this.glow.scale.setScalar(b.radius * 26);
      }
    }
    if (detailed) this.ground.update(body, r, t, Math.max(camAlt, 2));
    else this.ground.mesh.visible = false;
    this.air.update(body, eye, sun, camera);

    // Light.
    const L = lightAt(body, r, sun),
      sunE = this.lit(body, r, sun) ? 1 : 0;
    this.sunLight.position.set(...scale(sun, 100));
    this.sunLight.color.copy(L.sun);
    this.sunLight.intensity = 3.1 * sunE;
    this.fill.position.set(...up);
    this.fill.color.copy(L.sky).multiplyScalar(4).addScalar(0.07);
    this.fill.groundColor.setRGB(0.11 + L.day * 0.32, 0.11 + L.day * 0.3, 0.12 + L.day * 0.24);
    this.fill.intensity = 1.3;
    const G = lightAt(body, scale(up, body.radius + 1), sun),
      u = this.ground.mat.uniforms;
    u.uSun.value.set(...sun);
    u.uSunCol.value.copy(G.sun);
    u.uSky.value.copy(G.sky);
    u.uTime.value = clock;
    if (main && mainView && me && alt < 2e4) {
      const z = qrot(me.q, [0, 0, 1]),
        com = mainView.com[2];
      u.uA.value.set(...scale(z, main.bottom - com + main.radius * 0.6));
      u.uB.value.set(...scale(z, main.top - com - main.radius * 0.6));
      u.uRad.value = main.radius;
    } else u.uRad.value = 0;
    const overhead = lightAt(body, eye, sun).day;
    (this.stars.material as THREE.PointsMaterial).opacity = 1 - step(0.02, 0.35, overhead);

    this.pad.visible = body.id === sys.home && len(sub(r, toInertial(body, scale(padDir, body.radius), t))) < 4e4;
    if (this.pad.visible) {
      const c = toInertial(body, scale(padDir, body.radius + LAUNCH_SITE.alt), t),
        a = rotAngle(body, t);
      this.pad.position.set(...sub(c, r));
      // Pad axes: X east, Y north, Z up at longitude 0.
      this.pad.quaternion.setFromRotationMatrix(
        new THREE.Matrix4().makeBasis(
          new THREE.Vector3(-Math.sin(a), Math.cos(a), 0),
          new THREE.Vector3(0, 0, 1),
          new THREE.Vector3(Math.cos(a), Math.sin(a), 0),
        ),
      );
    }

    for (const p of poses) {
      if (p === me) continue;
      const rel = p.body === body.id ? sub(p.r, r) : null,
        v = store.viewAt(p.id, t)?.view;
      if (!rel || len(rel) < 60 || len(rel) > 2e6) continue;
      over.add({
        rel,
        label: v?.name ?? p.id,
        sub: fmtDist(len(rel)),
        color: v?.kind === 'debris' ? DEBRIS : v?.kind === 'rock' ? ROCK : '#8fd3f7',
        shape: 'ring',
        rank: v?.kind === 'debris' ? 1 : 5,
        dim: v?.kind === 'debris',
        pick: { kind: 'vessel', id: p.id },
      });
    }
    over.draw(camera);
  }

  private lit(b: Body, r: V3, sun: V3): boolean {
    const k = dot(r, sun);
    return k > 0 || len(madd(r, sun, -k)) > b.radius;
  }

  private animate(c: Craft, v: VesselView, p: Pose, b: Body, clock: number): void {
    const wind = sub(p.v, cross(spin(b), p.r)),
      speed = len(wind),
      a = air(b, len(p.r) - b.radius),
      flux = 0.5 * a.rho * speed ** 3;
    // Fuel is known per vessel, not per tank, so an engine starved behind a decoupler shows up only as missing thrust.
    const has = (k: string): boolean => (v.resources[k]?.amount ?? 1) > 1e-3;
    const fuel = (q: PartView): boolean =>
      q.cat === 'booster'
        ? has('solid')
        : v.telemetry.max_thrust === 0
          ? false
          : q.def === 'eng-nuclear'
            ? has('lh2')
            : q.def === 'eng-ion'
              ? has('xenon')
              : has('methalox');
    c.update(v, {
      throttle: p.th,
      time: clock,
      pressure: a.p / 101325,
      ground: p.ground,
      fuel,
      plasma: step(1300, 1900, speed) * step(3e5, 4e6, flux),
      flow: speed > 1 && a.rho > 1e-6 ? qrot(qconj(p.q as Quat), norm(wind)) : qrot(qconj(p.q as Quat), scale(norm(p.r), -1)),
    });
  }
}

/** Fixed star field shared by both views. */
export function makeStars(): THREE.Points {
  const n = 2600,
    pos = new Float32Array(n * 3),
    col = new Float32Array(n * 3);
  let s = 12345;
  const rand = (): number => {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    return (s >>> 8) / 16777216;
  };
  for (let i = 0; i < n; i++) {
    const z = rand() * 2 - 1,
      a = rand() * Math.PI * 2,
      k = Math.sqrt(1 - z * z),
      b = 0.12 + 0.7 * rand() ** 5,
      w = rand();
    pos.set([k * Math.cos(a), k * Math.sin(a), z], i * 3);
    col.set([b * (0.85 + 0.15 * w), b * 0.92, b * (1 - 0.15 * w)], i * 3);
  }
  const g = new THREE.BufferGeometry()
    .setAttribute('position', new THREE.BufferAttribute(pos, 3))
    .setAttribute('color', new THREE.BufferAttribute(col, 3));
  const p = new THREE.Points(
    g,
    new THREE.PointsMaterial({
      size: 1.6,
      sizeAttenuation: false,
      vertexColors: true,
      transparent: false,
      depthTest: false,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.SrcAlphaFactor,
      blendDst: THREE.OneFactor,
    }),
  );
  p.renderOrder = -5;
  p.frustumCulled = false;
  // Stars sit at infinity: keep them centred on the camera.
  p.onBeforeRender = (_r, _s, camera) => {
    p.position.copy(camera.position);
    p.scale.setScalar((camera as THREE.PerspectiveCamera).far * 0.5);
    p.updateMatrixWorld();
    p.modelViewMatrix.multiplyMatrices(camera.matrixWorldInverse, p.matrixWorld);
  };
  return p;
}
