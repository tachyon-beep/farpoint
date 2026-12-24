import * as THREE from 'three';
import { type V3, clamp } from '../src/core/vec.ts';
import type { PartView, VesselView } from '../src/server/contract.ts';

const LOG_V = '#include <common>\n#include <logdepthbuf_pars_vertex>\n',
  LOG_F = '#include <common>\n#include <logdepthbuf_pars_fragment>\n';
const HULL = 0xe4e6e8,
  DARK = 0x2b2f35,
  STEEL = 0x8b939c,
  FOIL = 0xb8893a,
  ORANGE = 0xc7682c,
  FAULTY = new THREE.Color(0xb8281c);

type Mat = THREE.MeshStandardMaterial;
const mat = (color: number, metalness = 0.15, roughness = 0.6): Mat => new THREE.MeshStandardMaterial({ color, metalness, roughness });
/** Cylinder or cone along Z. */
const tube = (top: number, bottom: number, h: number, m: THREE.Material, seg = 32, open = false): THREE.Mesh => {
  const g = new THREE.CylinderGeometry(top, bottom, h, seg, 1, open);
  g.rotateX(Math.PI / 2);
  return new THREE.Mesh(g, m);
};
const box = (x: number, y: number, z: number, m: THREE.Material): THREE.Mesh => new THREE.Mesh(new THREE.BoxGeometry(x, y, z), m);
/** Surface of revolution about Z from [radius, z] pairs listed bottom to top. */
const lathe = (pts: [number, number][], m: THREE.Material, seg = 32): THREE.Mesh => {
  const g = new THREE.LatheGeometry(
    pts.map(([r, z]) => new THREE.Vector2(Math.max(r, 1e-4), z)),
    seg,
  );
  g.rotateX(Math.PI / 2);
  return new THREE.Mesh(g, m);
};
const at = <T extends THREE.Object3D>(o: T, x: number, y: number, z: number): T => {
  o.position.set(x, y, z);
  return o;
};
/** Bar between two points in the XZ plane. */
const strut = (a: [number, number], b: [number, number], w: number, m: THREE.Material): THREE.Mesh => {
  const dx = b[0] - a[0],
    dz = b[1] - a[1],
    s = box(w, w, Math.hypot(dx, dz), m);
  s.position.set((a[0] + b[0]) / 2, 0, (a[1] + b[1]) / 2);
  s.rotation.y = Math.atan2(dx, dz);
  return s;
};

// ---- Exhaust and plasma ----------------------------------------------------------------

const JET_V = `${LOG_V}
uniform float uR,uLen,uGrow,uCap,uTime; varying float vS; varying vec3 vN; varying vec3 vP;
void main(){ float s=position.z; vS=s;
  float r=uR*(uCap>.5?sqrt(min(1.,s*7.))*(1.+s*uGrow):1.+uGrow*pow(s,.65)); r*=1.+.03*sin(uTime*47.+s*30.);
  vec4 w=modelMatrix*vec4(position.xy*r,-s*uLen,1.); vP=w.xyz; vN=normalize(mat3(modelMatrix)*vec3(position.xy,uCap*.5*(1.-s))); gl_Position=projectionMatrix*viewMatrix*w;
  #include <logdepthbuf_vertex>
}`;
const JET_F = `${LOG_F}
uniform vec3 uTint; uniform float uPow,uCore,uTime,uCap; varying float vS; varying vec3 vN; varying vec3 vP;
void main(){
  #include <logdepthbuf_fragment>
  float f=abs(dot(normalize(vN),normalize(cameraPosition-vP))), k=pow(1.-vS,1.7)*uPow;
  float a=k*(uCap>.5?((1.1-f)*.7+.12)*smoothstep(0.,.05,vS):.8*smoothstep(0.,.9,f)); a*=.93+.07*sin(uTime*60.+vS*40.);
  vec3 c=mix(uTint,vec3(1.,.97,.92),uCore*pow(1.-vS,4.)*f*f);
  gl_FragColor=vec4(c*min(a,1.6),clamp(a,0.,1.)*.75);
  #include <colorspace_fragment>
}`;
let jetGeo: THREE.BufferGeometry | null = null;
class Jet {
  readonly mesh: THREE.Mesh;
  readonly u: Record<string, THREE.IUniform>;
  constructor(tint: number, core: number, cap = 0) {
    if (!jetGeo) {
      jetGeo = new THREE.CylinderGeometry(1, 1, 1, 28, 18, true);
      jetGeo.rotateX(Math.PI / 2);
      jetGeo.translate(0, 0, 0.5);
    }
    this.u = {
      uR: { value: 1 },
      uLen: { value: 1 },
      uGrow: { value: 0.5 },
      uCap: { value: cap },
      uTime: { value: 0 },
      uTint: { value: new THREE.Color(tint) },
      uPow: { value: 0 },
      uCore: { value: core },
    };
    this.mesh = new THREE.Mesh(
      jetGeo,
      new THREE.ShaderMaterial({
        vertexShader: JET_V,
        fragmentShader: JET_F,
        uniforms: this.u,
        transparent: true,
        depthWrite: false,
        blending: THREE.CustomBlending,
        blendSrc: THREE.OneFactor,
        blendDst: THREE.OneMinusSrcAlphaFactor,
        side: THREE.DoubleSide,
      }),
    );
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.renderOrder = 8;
  }
}

// ---- Parts -------------------------------------------------------------------------------

interface Built {
  group: THREE.Group;
  mats: Mat[];
  engine?: { r: number; z: number };
}

/** Lumpy boulder; the shape is fixed so it looks the same on every visit. */
function boulder(r: number, m: THREE.Material): THREE.Mesh {
  const g = new THREE.IcosahedronGeometry(r, 9),
    q = g.attributes.position,
    v = new THREE.Vector3();
  const lump = (x: number, y: number, z: number): number =>
    Math.sin(x * 2.1 + 1.3 * Math.sin(y * 1.7 + 0.4)) * Math.cos(z * 2.4 + 0.9 * Math.sin(x * 1.9));
  for (let i = 0; i < q.count; i++) {
    v.fromBufferAttribute(q, i).normalize();
    const { x, y, z } = v,
      k = 0.92 + 0.1 * lump(x, y, z) + 0.05 * lump(y * 2.7 + 2, z * 2.7, x * 2.7) + 0.025 * lump(z * 6.3, x * 6.3 + 4, y * 6.3);
    v.multiplyScalar(r * k);
    q.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return new THREE.Mesh(g, m);
}

function buildPart(p: PartView): Built {
  const g = new THREE.Group(),
    mats: Mat[] = [],
    r = p.d / 2,
    h = p.h;
  const M = (color: number, metal?: number, rough?: number): Mat => {
    const m = mat(color, metal, rough);
    mats.push(m);
    return m;
  };
  const top = r * Math.sqrt(clamp(p.blunt, 0, 1));
  let engine: Built['engine'];
  // In the part frame +X points away from the hull for side-mounted parts.
  const bell = (rr: number, zTop: number, zBot: number, m: THREE.Material): void => {
    const L = zTop - zBot,
      t = rr * 0.36;
    const b = lathe(
      [
        [rr, zBot],
        [rr * 0.93, zBot + L * 0.2],
        [rr * 0.72, zBot + L * 0.55],
        [t, zBot + L * 0.86],
        [t, zTop],
      ],
      m,
    );
    (b.material as Mat).side = THREE.DoubleSide;
    g.add(b);
    engine = { r: rr, z: zBot };
  };
  const chute = (): void => {
    g.add(p.radial ? at(box(p.d, p.d * 1.1, h, M(ORANGE)), 0, 0, 0) : tube(top, r, h, M(ORANGE)));
  };
  switch (p.cat) {
    case 'engine': {
      const mount = Math.min(h * 0.35, 0.6);
      if (p.radial) {
        g.add(at(box(p.d * 0.6, p.d * 0.8, h * 0.5, M(STEEL, 0.5, 0.4)), 0, 0, h * 0.2));
        bell(r * 0.7, h * 0.05, -h / 2, M(DARK, 0.6, 0.45));
        break;
      }
      g.add(
        at(tube(r * 0.96, r * 0.7, mount * 0.55, M(STEEL, 0.55, 0.4)), 0, 0, h / 2 - mount * 0.275),
        at(tube(r * 0.4, r * 0.4, mount, M(DARK, 0.5, 0.5)), 0, 0, h / 2 - mount * 0.6),
      );
      bell(r * 0.8, h / 2 - mount * 0.8, -h / 2, M(0x4a4038, 0.65, 0.42));
      break;
    }
    case 'booster': {
      const noz = Math.min(h * 0.14, r * 1.1),
        body = h - noz,
        w = M(HULL);
      g.add(at(tube(r, r, body, w), 0, 0, noz / 2));
      for (const k of [-0.3, 0.02, 0.34])
        g.add(at(tube(r * 1.012, r * 1.012, Math.min(0.12, h * 0.05), M(0x9aa1a8)), 0, 0, noz / 2 + body * k));
      g.add(at(tube(r * 1.008, r * 1.008, body * 0.08, M(0xb3402c)), 0, 0, noz / 2 + body * 0.42));
      bell(r * 0.68, -h / 2 + noz, -h / 2, M(DARK, 0.5, 0.5));
      break;
    }
    case 'tank': {
      const lh2 = p.def.startsWith('lh2');
      if (p.radial) {
        g.add(new THREE.Mesh(new THREE.SphereGeometry(r, 20, 14), M(HULL)));
        break;
      }
      g.add(tube(r, r, h, M(lh2 ? 0xd58a4a : HULL)));
      const ring = M(lh2 ? 0x8f5428 : 0x40464e),
        e = Math.min(0.06 + r * 0.02, h * 0.12);
      g.add(at(tube(r * 1.01, r * 1.01, e, ring), 0, 0, h / 2 - e / 2), at(tube(r * 1.01, r * 1.01, e, ring), 0, 0, -h / 2 + e / 2));
      // A half-dark roll band makes rotation visible.
      if (h > 0.9 && !lh2) {
        const q = new THREE.CylinderGeometry(r * 1.006, r * 1.006, h * 0.2, 16, 1, true, 0, Math.PI / 2);
        q.rotateX(Math.PI / 2);
        g.add(at(new THREE.Mesh(q, M(DARK)), 0, 0, h * 0.28));
      }
      break;
    }
    case 'command': {
      if (p.def.startsWith('probe')) {
        g.add(tube(r, r, h, M(FOIL, 0.7, 0.35), 8), at(tube(r * 1.01, r * 1.01, h * 0.2, M(DARK), 8), 0, 0, 0));
        break;
      }
      const white = M(p.blunt > 0.9 ? HULL : 0xd3d6d9),
        can = p.def.startsWith('can');
      g.add(can ? tube(top, r, h, M(FOIL, 0.45, 0.45), 12) : tube(top, r, h, white));
      if (!can) g.add(at(tube(r * 1.004, r * 1.01, h * 0.08, M(DARK)), 0, 0, -h * 0.46));
      const glass = M(0x14202c, 0.8, 0.12),
        slope = Math.atan2(r - top, h);
      for (const a of p.blunt > 0.9 ? [-0.5, 0, 0.5, 2.6, 3.14, 3.68] : [-0.42, 0.42]) {
        const w = box(0.05, r * 0.34, h * 0.2, glass),
          z = h * 0.12,
          rr = r + (top - r) * (0.5 + z / h),
          piv = new THREE.Group();
        w.position.set(rr, 0, z);
        w.rotation.y = -slope;
        piv.rotation.z = a;
        piv.add(w);
        g.add(piv);
      }
      break;
    }
    case 'aero': {
      if (p.radial) {
        const s = new THREE.Shape([
          new THREE.Vector2(-r, h / 2),
          new THREE.Vector2(r, -h * 0.1),
          new THREE.Vector2(r, -h / 2),
          new THREE.Vector2(-r, -h / 2),
        ]);
        const q = new THREE.ExtrudeGeometry(s, { depth: 0.06, bevelEnabled: false });
        q.translate(0, 0, -0.03);
        q.rotateX(Math.PI / 2);
        g.add(new THREE.Mesh(q, M(0x5a636d, 0.3, 0.5)));
        break;
      }
      const pts: [number, number][] = [];
      for (let i = 0; i <= 14; i++) {
        const s = i / 14;
        pts.push([r * Math.pow(1 - s ** 1.7, 0.75), -h / 2 + h * s]);
      }
      g.add(lathe(pts, M(p.def.startsWith('fairing') ? 0xeceef0 : 0xb9402d)));
      if (p.def.startsWith('fairing')) g.add(at(tube(r * 1.01, r * 1.01, h * 0.05, M(DARK)), 0, 0, -h * 0.47));
      break;
    }
    case 'thermal':
      g.add(
        lathe(
          [
            [0, -h / 2],
            [r * 0.6, -h / 2 + h * 0.1],
            [r * 0.92, -h * 0.2],
            [r, h * 0.1],
            [r, h / 2],
            [0, h / 2],
          ],
          M(0x3a2c24, 0, 0.95),
        ),
      );
      break;
    case 'recovery':
      chute();
      break;
    case 'landing': {
      if (p.def.startsWith('wheel')) {
        const w = tube(r, r, p.d * 0.45, M(DARK, 0, 0.9), 20);
        w.geometry.rotateY(Math.PI / 2);
        g.add(w, strut([-r, h * 0.4], [0, 0], 0.08, M(STEEL, 0.6, 0.4)));
        break;
      }
      const m = M(STEEL, 0.6, 0.4),
        w = Math.max(0.07, p.d * 0.28),
        reach = h * 0.95;
      if (p.dep) {
        const foot: [number, number] = [reach * 0.35, -reach + w * 0.5];
        g.add(
          strut([-r, h * 0.3], foot, w, m),
          strut([-r, -h * 0.25], [foot[0] * 0.55, -reach * 0.5], w * 0.6, m),
          at(tube(w * 1.4, w * 1.9, w, M(DARK)), foot[0], 0, foot[1]),
        );
      } else g.add(at(box(w, w, h, m), -r + w / 2, 0, 0), at(box(w * 1.6, w * 2.2, w, M(DARK)), -r + w, 0, -h / 2 + w));
      break;
    }
    case 'power': {
      if (p.def.startsWith('solar')) {
        const cell = M(0x1c3a78, 0.5, 0.25),
          frame = M(STEEL, 0.5, 0.4);
        if (p.def === 'solar-s') {
          g.add(at(box(0.04, p.d, h, cell), -r + 0.02, 0, 0));
          break;
        }
        if (p.dep) {
          const L = h * 2.4,
            n = 4;
          g.add(at(box(L, 0.05, 0.05, frame), L / 2 - r, 0, 0));
          for (let i = 0; i < n; i++) g.add(at(box((L / n) * 0.92, 0.03, h * 0.62, cell), -r + (L * (i + 0.55)) / n, 0, 0));
        } else
          g.add(at(box(p.d * 0.5, p.d, h, frame), -r + p.d * 0.25, 0, 0), at(box(0.03, p.d * 0.9, h * 0.9, cell), -r + p.d * 0.5, 0, 0));
        break;
      }
      if (p.def === 'rtg') {
        g.add(tube(r * 0.6, r * 0.6, h, M(DARK), 12));
        for (let i = 0; i < 6; i++) {
          const f = box(p.d, 0.02, h * 0.85, M(STEEL));
          f.rotation.z = (i * Math.PI) / 6;
          g.add(f);
        }
        break;
      }
      g.add(p.radial ? box(p.d, p.d, h, M(0x55606b)) : tube(r, r, h, M(0x55606b)));
      break;
    }
    case 'comms': {
      const m = M(0xd5d9dd, 0.4, 0.4);
      if (p.h > p.d * 2.5) {
        g.add(at(tube(0.02, 0.035, p.dep ? h * 1.4 : h, m, 8), 0, 0, p.dep ? h * 0.2 : 0));
        break;
      }
      const dish = lathe(
        [
          [0, 0],
          [r * 0.6, r * 0.12],
          [r * (p.dep ? 1.3 : 0.7), r * (p.dep ? 0.5 : 0.9)],
        ],
        m,
      );
      (dish.material as Mat).side = THREE.DoubleSide;
      if (p.radial) {
        dish.rotation.y = Math.PI / 2;
        dish.position.x = -r * 0.5;
      }
      g.add(dish, p.radial ? strut([-r, 0], [-r * 0.4, 0], 0.06, M(DARK)) : at(tube(0.05, 0.08, h / 2, M(DARK), 8), 0, 0, -h / 4));
      break;
    }
    case 'structure': {
      if (p.def === 'rock') {
        const m = M(0x7d7064, 0, 1);
        m.flatShading = true;
        g.add(boulder(r, m));
        break;
      }
      if (p.def === 'truss') {
        const m = M(STEEL, 0.5, 0.5),
          k = r * 0.65;
        for (const [x, y] of [
          [k, k],
          [k, -k],
          [-k, k],
          [-k, -k],
        ])
          g.add(at(box(0.05, 0.05, h, m), x, y, 0));
        for (const z of [-h / 2 + 0.03, 0, h / 2 - 0.03]) g.add(at(box(k * 2, k * 2, 0.04, m), 0, 0, z));
        break;
      }
      if (p.radial) {
        g.add(box(p.d, p.d * 0.6, h, M(0x565d66, 0.4, 0.5)));
        break;
      }
      g.add(tube(top, r, h, M(p.def.startsWith('dec') ? 0x3b4048 : 0xc9cdd1, 0.3, 0.5)));
      if (p.def.startsWith('dec')) g.add(tube(r * 1.012, r * 1.012, h * 0.35, M(0xc9a13b)));
      break;
    }
    case 'docking':
      if (p.def === 'claw') {
        const m = M(STEEL, 0.6, 0.4),
          dark = M(DARK);
        g.add(at(tube(r * 0.75, r, h * 0.45, M(0xc9a13b)), 0, 0, -h * 0.27), at(tube(r * 0.4, r * 0.5, h * 0.3, dark), 0, 0, h * 0.05));
        for (let i = 0; i < 4; i++) {
          const f = new THREE.Group();
          f.rotation.z = ((i + 0.5) * Math.PI) / 2;
          f.add(strut([r * 0.6, -h * 0.1], [r * 0.95, h * 0.22], 0.09, m), strut([r * 0.95, h * 0.22], [r * 0.55, h * 0.58], 0.07, dark));
          g.add(f);
        }
        break;
      }
      g.add(tube(r * 0.82, r, h, M(0x767e87, 0.6, 0.4)), at(tube(r * 0.55, r * 0.6, h * 0.3, M(DARK)), 0, 0, h * 0.42));
      break;
    case 'crew': {
      if (p.radial) {
        g.add(
          box(p.d, p.d, h, M(0xd8d2c0)),
          box(p.d * 1.03, p.d * 0.22, h * 1.02, M(0x4e7d5a)),
          at(box(p.d * 1.03, p.d * 1.03, 0.04, M(DARK)), 0, 0, 0),
        );
        break;
      }
      const band = (z: number, w: number, c: number): void => {
        g.add(at(tube(r * 1.012, r * 1.012, w, M(c)), 0, 0, z));
      };
      if (p.def === 'shelter') {
        g.add(tube(r, r, h, M(FOIL, 0.65, 0.4), 16));
        band(0, h * 0.28, DARK);
        band(0, h * 0.1, 0xe0b52e);
        break;
      }
      if (p.def === 'recycler') {
        g.add(
          tube(r * 0.86, r * 0.86, h, M(DARK)),
          at(tube(r, r, h * 0.16, M(STEEL, 0.5, 0.4)), 0, 0, h * 0.42),
          at(tube(r, r, h * 0.16, M(STEEL, 0.5, 0.4)), 0, 0, -h * 0.42),
        );
        const pipe = M(0x6fae8a, 0.3, 0.5);
        for (let i = 0; i < 8; i++) {
          const a = (i * Math.PI) / 4;
          g.add(at(tube(r * 0.1, r * 0.1, h * 0.7, pipe, 10), Math.cos(a) * r * 0.9, Math.sin(a) * r * 0.9, 0));
        }
        break;
      }
      g.add(tube(r, r, h, M(0xd8d2c0)));
      band(h * 0.3, h * 0.14, 0x4e7d5a);
      band(-h * 0.3, h * 0.14, 0x4e7d5a);
      break;
    }
    default: {
      if (p.def === 'scanner') {
        g.add(
          at(box(p.d * 0.5, p.d * 0.8, h * 0.8, M(0xcfd6dc)), -r * 0.45, 0, 0),
          at(box(0.05, p.d * 1.5, h * 0.9, M(FOIL, 0.7, 0.35)), r * 0.35, 0, 0),
          strut([-r * 0.2, 0], [r * 0.35, 0], 0.08, M(DARK)),
        );
        break;
      }
      if (p.def === 'drill' && p.radial) {
        g.add(
          at(box(p.d * 0.5, p.d * 0.5, h * 0.7, M(0xb9953a)), -r * 0.4, 0, h * 0.12),
          at(tube(0.12, 0.02, h * 0.7, M(STEEL, 0.7, 0.3), 10), p.dep ? r * 0.4 : -r * 0.2, 0, p.dep ? -h * 0.75 : -h * 0.25),
        );
        break;
      }
      g.add(
        p.radial
          ? box(p.d * 0.9, p.d * 0.9, h, M(p.cat === 'science' ? 0xcfd6dc : 0x868e97))
          : tube(top, r, h, M(p.cat === 'industry' ? 0x9b7b3a : 0xaeb5bc)),
      );
    }
  }
  return { group: g, mats, engine };
}

function buildCanopy(p: PartView): THREE.Group {
  const g = new THREE.Group(),
    full = p.dep === 2,
    big = p.def.includes('big'),
    drogue = p.def.includes('drogue');
  const R = full ? (big ? 7 : drogue ? 2.4 : 5) : big ? 1.3 : 0.9,
    L = full ? R * 2.4 : 8;
  const pts: [number, number][] = [];
  for (let i = 0; i <= 10; i++) {
    const a = (i / 10) * (Math.PI / 2) * (full ? 0.96 : 1);
    pts.push([R * Math.cos(a), L + R * (full ? 0.62 : 1.6) * Math.sin(a)]);
  }
  const geo = new THREE.LatheGeometry(
    pts.map(([r, z]) => new THREE.Vector2(r, z)),
    32,
  ).toNonIndexed();
  geo.rotateX(Math.PI / 2);
  // Alternate gores.
  const q = geo.attributes.position,
    col = new Float32Array(q.count * 3);
  for (let i = 0; i < q.count; i += 3) {
    const x = (q.getX(i) + q.getX(i + 1) + q.getX(i + 2)) / 3,
      y = (q.getY(i) + q.getY(i + 1) + q.getY(i + 2)) / 3,
      odd = Math.floor(((Math.atan2(y, x) + Math.PI) / (2 * Math.PI)) * 16 + 1e-3) & 1;
    for (let k = 0; k < 3; k++) col.set(odd ? [0.83, 0.28, 0.1] : [0.9, 0.9, 0.88], (i + k) * 3);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.add(new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.9 })));
  const l: number[] = [];
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    l.push(0, 0, 0, R * Math.cos(a), R * Math.sin(a), L);
  }
  g.add(
    new THREE.LineSegments(
      new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(l, 3)),
      new THREE.LineBasicMaterial({ color: 0xc8ccd0, transparent: true, opacity: 0.6 }),
    ),
  );
  return g;
}

export interface CraftEnv {
  throttle: number;
  time: number;
  /** Air pressure over one atmosphere. */ pressure: number;
  /** 0-1 entry plasma strength. */ plasma: number;
  /** Airflow direction in the vessel frame (velocity through the air). */ flow: V3;
  fuel: (p: PartView) => boolean;
  ground: boolean;
}

const shapeKey = (v: VesselView): string => v.parts.map((p) => `${p.id}:${p.dep}`).join('|');

/** Meshes for one vessel. The group origin is the centre of mass. */
export class Craft {
  readonly group = new THREE.Group();
  /** Extent along the axis from the centre of mass, and widest radius. */
  top = 1;
  bottom = -1;
  radius = 1;
  span = 2;
  private readonly inner = new THREE.Group();
  private key = '';
  private parts = new Map<string, Built>();
  private jets: { p: PartView; jet: Jet }[] = [];
  private canopies: THREE.Group[] = [];
  private readonly plasma = new Jet(0xff7a3a, 0.7, 1);

  constructor() {
    this.group.add(this.inner, this.plasma.mesh);
  }

  sync(v: VesselView): void {
    const key = shapeKey(v);
    this.inner.position.set(-v.com[0], -v.com[1], -v.com[2]);
    if (key !== this.key) {
      this.key = key;
      this.clear();
      this.top = -Infinity;
      this.bottom = Infinity;
      this.radius = 0.2;
      for (const p of v.parts) {
        const b = buildPart(p);
        b.group.position.set(...p.pos);
        // Flip first, then turn the part's outward side to its azimuth.
        b.group.rotation.set(p.dir < 0 ? Math.PI : 0, 0, p.az, 'ZYX');
        this.inner.add(b.group);
        this.parts.set(p.id, b);
        if (b.engine) {
          const ion = p.def.includes('ion'),
            nuke = /nuc|nerv|lh2/.test(p.def),
            jet = new Jet(p.cat === 'booster' ? 0xff9440 : ion ? 0x5aa8ff : nuke ? 0xff8a6a : 0xff9a55, p.cat === 'booster' ? 1 : 0.85);
          jet.mesh.position.set(0, 0, b.engine.z);
          jet.u.uR.value = b.engine.r * 0.92;
          b.group.add(jet.mesh);
          this.jets.push({ p, jet });
        }
        if (p.cat === 'recovery' && (p.dep === 1 || p.dep === 2)) {
          const c = buildCanopy(p);
          c.position.set(...p.pos);
          this.inner.add(c);
          this.canopies.push(c);
        }
        this.top = Math.max(this.top, p.pos[2] + p.h / 2);
        this.bottom = Math.min(this.bottom, p.pos[2] - p.h / 2);
        this.radius = Math.max(this.radius, p.radial ? 0 : Math.hypot(p.pos[0], p.pos[1]) + p.d / 2);
      }
    }
    if (this.parts.size)
      this.inner.traverse((o) => {
        if (o.renderOrder < 8) o.renderOrder = 5;
      });
    this.span = Math.max(this.top - this.bottom, this.radius * 2);
    for (const p of v.parts) {
      const b = this.parts.get(p.id)!,
        k = clamp((p.heat - 0.4) / 0.6, 0, 1);
      // Failed parts are painted dull red, with a little glow so they still show at night.
      for (const m of b.mats) {
        const base: THREE.Color = (m.userData.base ??= m.color.clone());
        m.color.copy(base);
        if (p.fault) m.color.lerp(FAULTY, 0.8);
        m.emissive.setRGB(k * 1.2 + (p.fault ? 0.1 : 0), k * k * 0.5, k * k * k * 0.15);
      }
    }
    for (const j of this.jets) j.p = v.parts.find((p) => p.id === j.p.id) ?? j.p;
  }

  update(v: VesselView, e: CraftEnv): void {
    for (const { p, jet } of this.jets) {
      const k = !p.on || !e.fuel(p) ? 0 : p.cat === 'booster' ? 1 : e.throttle,
        thin = 1 - clamp(e.pressure * 1.6, 0, 1);
      jet.mesh.visible = k > 0.005;
      if (!jet.mesh.visible) continue;
      const r = jet.u.uR.value as number,
        ion = p.def.includes('ion');
      jet.u.uLen.value = r * (ion ? 7 : 7 + 7 * thin) * (0.35 + 0.65 * k);
      jet.u.uGrow.value = ion ? 0.2 : 0.15 + 2.2 * thin;
      jet.u.uPow.value = (0.55 + 0.6 * k) * (1.5 - 0.65 * thin);
      jet.u.uTime.value = e.time;
    }
    const z = new THREE.Vector3(0, 0, 1),
      f = new THREE.Vector3(...e.flow),
      still = f.lengthSq() < 1e-6;
    if (still) f.set(0, 0, -1);
    f.normalize();
    // Canopies trail behind the airflow.
    const trail = f.clone().negate();
    this.canopies.forEach((c, i) => {
      c.visible = !e.ground;
      c.quaternion.setFromUnitVectors(z, trail);
      if (this.canopies.length > 1) {
        const a = (i / this.canopies.length) * Math.PI * 2,
          t = new THREE.Vector3(Math.cos(a), Math.sin(a), 0).multiplyScalar(0.34);
        c.quaternion.multiply(new THREE.Quaternion().setFromUnitVectors(z, t.add(z).normalize()));
      }
    });
    const m = this.plasma.mesh;
    m.visible = e.plasma > 0.01;
    if (m.visible) {
      const ax = Math.abs(f.z),
        lead = ax * (f.z > 0 ? this.top - v.com[2] : v.com[2] - this.bottom) + (1 - ax) * this.radius,
        w = this.radius * ax + this.span * 0.5 * Math.sqrt(1 - ax * ax);
      m.position.copy(f).multiplyScalar(lead + w * 0.35);
      m.quaternion.setFromUnitVectors(z, f);
      this.plasma.u.uR.value = w * 1.25;
      this.plasma.u.uLen.value = this.span * 1.6 + w * 6;
      this.plasma.u.uGrow.value = 0.5;
      this.plasma.u.uPow.value = e.plasma * 1.1;
      this.plasma.u.uTime.value = e.time;
    }
  }

  private clear(): void {
    this.inner.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry && m.geometry !== jetGeo) m.geometry.dispose();
      if (m.material) (Array.isArray(m.material) ? m.material : [m.material]).forEach((x) => x.dispose());
    });
    this.inner.clear();
    this.parts.clear();
    this.jets = [];
    this.canopies = [];
  }
  dispose(): void {
    this.clear();
    (this.plasma.mesh.material as THREE.Material).dispose();
    this.group.removeFromParent();
  }
}
