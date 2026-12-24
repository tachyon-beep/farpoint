import * as THREE from 'three';
import { type V3, clamp, cross, dot, len, norm, scale, sub, TAU } from '../src/core/vec.ts';
import { type Body, rotAngle, terrain, toFixed, toInertial } from '../src/core/bodies.ts';

type RGB = [number, number, number];
const hex = (h: string): RGB => {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};
const lerp3 = (a: RGB, b: RGB, k: number): RGB => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
const mul = (a: RGB, k: number): RGB => [Math.min(1, a[0] * k), Math.min(1, a[1] * k), Math.min(1, a[2] * k)];
const step = (a: number, b: number, x: number): number => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const ICE: RGB = [0.88, 0.91, 0.94],
  SAND: RGB = [0.72, 0.65, 0.47];

/** Surface colour (sRGB, 0-1) at a body-fixed unit direction with terrain height h. Follows the biome bands of the simulator. */
export function surfaceColor(b: Body, d: V3, h: number): RGB {
  const hue = hex(b.hue),
    lat = Math.abs(d[2]);
  if (!b.surface) {
    if (b.kind === 'star') return [1, 0.93, 0.78];
    const y = d[2] + 0.012 * Math.sin(Math.atan2(d[1], d[0]) * 7 + d[2] * 30),
      k = 0.5 + 0.28 * Math.sin(y * 21) + 0.16 * Math.sin(y * 47 + 1.3) + 0.06 * Math.sin(y * 113);
    return lerp3(mul(hue, 0.6), lerp3(hue, [0.93, 0.9, 0.72], 0.55), clamp(k, 0, 1));
  }
  const x = h / b.relief,
    polar = step(0.9, 0.95, lat);
  let c: RGB;
  if (b.ocean && h <= 0) {
    const deep: RGB = b.atm?.oxygen ? [0.045, 0.14, 0.27] : mul(hue, 0.38),
      shallow: RGB = b.atm?.oxygen ? [0.11, 0.33, 0.42] : mul(hue, 0.7);
    c = lerp3(shallow, deep, step(0, 0.22, -x));
  } else if (b.atm?.oxygen) {
    const low = lerp3([0.42, 0.46, 0.22], [0.2, 0.36, 0.16], step(0.12, 0.4, lat));
    c = lerp3(SAND, low, step(30, 110, h));
    c = lerp3(c, [0.43, 0.38, 0.27], step(0.2, 0.36, x));
    c = lerp3(c, [0.42, 0.4, 0.38], step(0.45, 0.6, x));
    c = lerp3(c, ICE, step(0.68, 0.8, x));
  } else {
    c = lerp3(mul(hue, 0.55), hue, step(0.02, 0.28, x));
    c = lerp3(c, lerp3(hue, [1, 1, 1], 0.4), step(0.35, 0.9, x));
  }
  return lerp3(c, ICE, polar * (b.kind === 'star' ? 0 : 0.85));
}

// ---- Globe -----------------------------------------------------------------------

const TW = 2048,
  TH = 1024;
/** Unit sphere with poles on Z and longitude 0 at the middle of the texture. */
function globeGeometry(nu: number, nv: number): THREE.BufferGeometry {
  const pos: number[] = [],
    uv: number[] = [],
    idx: number[] = [];
  for (let j = 0; j <= nv; j++)
    for (let i = 0; i <= nu; i++) {
      const la = (j / nv - 0.5) * Math.PI,
        lo = (i / nu - 0.5) * TAU;
      pos.push(Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la));
      uv.push(i / nu, j / nv);
      if (i < nu && j < nv) {
        const a = j * (nu + 1) + i,
          b = a + nu + 1;
        idx.push(a, a + 1, b, a + 1, b + 1, b);
      }
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}
let globeGeo: THREE.BufferGeometry | null = null;

/** Colour and slope maps of one body, computed a few rows at a time so the page stays responsive. */
class Bake {
  readonly color: THREE.DataTexture;
  readonly slope: THREE.DataTexture;
  private readonly h = new Float32Array(TW * TH);
  private readonly c = new Uint8Array(TW * TH * 4);
  private readonly s = new Uint8Array(TW * TH * 4);
  private row = 0;
  private readonly b: Body;
  done = false;
  constructor(b: Body) {
    this.b = b;
    this.color = new THREE.DataTexture(this.c, TW, TH);
    this.slope = new THREE.DataTexture(this.s, TW, TH);
    for (const t of [this.color, this.slope]) {
      t.wrapS = THREE.RepeatWrapping;
      t.magFilter = THREE.LinearFilter;
      t.minFilter = THREE.LinearMipmapLinearFilter;
      t.generateMipmaps = true;
      t.anisotropy = 8;
    }
    this.color.colorSpace = THREE.SRGBColorSpace;
  }
  work(until: number): boolean {
    const { b, h, c, s } = this;
    while (this.row < TH) {
      const j = this.row++,
        la = ((j + 0.5) / TH - 0.5) * Math.PI,
        cl = Math.cos(la),
        sl = Math.sin(la);
      for (let i = 0; i < TW; i++) {
        const lo = ((i + 0.5) / TW - 0.5) * TAU,
          d: V3 = [cl * Math.cos(lo), cl * Math.sin(lo), sl],
          a = terrain(b, d),
          rgb = surfaceColor(b, d, a),
          k = (j * TW + i) * 4;
        h[k / 4] = b.ocean ? Math.max(0, a) : a;
        c[k] = rgb[0] * 255;
        c[k + 1] = rgb[1] * 255;
        c[k + 2] = rgb[2] * 255;
        c[k + 3] = b.ocean && a <= 0 ? 255 : 0;
      }
      if (performance.now() > until) return false;
    }
    const dy = (Math.PI * b.radius) / TH;
    for (let j = 0; j < TH; j++) {
      const dx = Math.max(0.05, Math.cos(((j + 0.5) / TH - 0.5) * Math.PI)) * dy;
      for (let i = 0; i < TW; i++) {
        const k = j * TW,
          e = (h[k + ((i + 1) % TW)] - h[k + ((i + TW - 1) % TW)]) / (2 * dx),
          n = (h[Math.min(TH - 1, j + 1) * TW + i] - h[Math.max(0, j - 1) * TW + i]) / (2 * dy);
        s[(k + i) * 4] = clamp(128 + e * 400, 0, 255);
        s[(k + i) * 4 + 1] = clamp(128 + n * 400, 0, 255);
        s[(k + i) * 4 + 3] = 255;
      }
    }
    this.color.needsUpdate = this.slope.needsUpdate = true;
    return (this.done = true);
  }
}
const bakes = new Map<string, Bake>();
/** Continues pending surface maps for at most `ms`. */
export function pumpBakes(ms: number): void {
  const until = performance.now() + ms;
  for (const b of bakes.values()) if (!b.done && !b.work(until)) return;
}

const LOG_V = '#include <common>\n#include <logdepthbuf_pars_vertex>\n',
  LOG_F = '#include <common>\n#include <logdepthbuf_pars_fragment>\n';
const GLOBE_V = `${LOG_V}
varying vec2 vUv; varying vec3 vN; varying vec3 vE; varying vec3 vP;
void main(){ vUv=uv; mat3 m=mat3(modelMatrix); vN=normalize(m*position); vec3 e=vec3(-position.y,position.x,0.); vE=m*e;
  vec4 w=modelMatrix*vec4(position,1.); vP=w.xyz-cameraPosition; gl_Position=projectionMatrix*viewMatrix*w;
  #include <logdepthbuf_vertex>
}`;
const GLOBE_F = `${LOG_F}
uniform sampler2D uMap, uSlope; uniform float uBaked, uLit, uRim; uniform vec3 uHue, uSun, uAir;
varying vec2 vUv; varying vec3 vN; varying vec3 vE; varying vec3 vP;
void main(){
  #include <logdepthbuf_fragment>
  vec3 n=normalize(vN), v=normalize(-vP); vec4 t=vec4(uHue,0.);
  float raw=dot(n,uSun);
  if(uBaked>.5){ t=texture2D(uMap,vUv); vec2 s=(texture2D(uSlope,vUv).rg-.50196)*.6375; vec3 e=length(vE)>1e-9?normalize(vE):vec3(1.,0.,0.); n=normalize(n-1.6*(e*s.x+cross(n,e)*s.y)); }
  float d=max(dot(n,uSun),0.)*smoothstep(-.02,.06,raw), rim=pow(1.-max(dot(normalize(vN),v),0.),3.);
  vec3 c=t.rgb*(d*1.25+.03);
  c+=t.a*vec3(1.,.9,.75)*.5*pow(max(dot(reflect(-uSun,n),v),0.),60.)*step(0.,raw);
  c+=uAir*uRim*(rim*.9+.06)*smoothstep(-.15,.3,raw);
  gl_FragColor=vec4(mix(t.rgb*1.6,c,uLit),1.);
  #include <colorspace_fragment>
}`;

/** Colour of scattered light: vertical optical depth per channel. */
export function airTau(b: Body): V3 {
  if (!b.atm) return [0, 0, 0];
  const k = clamp(Math.sqrt(b.atm.p0 / 101325), 0.3, 2.2);
  if (b.atm.oxygen) return scale([0.047, 0.096, 0.27], k);
  const c = new THREE.Color(b.hue),
    m = Math.max(c.r, c.g, c.b);
  return scale([0.05 + 0.2 * (c.r / m), 0.05 + 0.2 * (c.g / m), 0.05 + 0.2 * (c.b / m)], k);
}

export class Globe {
  readonly mesh: THREE.Mesh;
  readonly b: Body;
  readonly mat: THREE.ShaderMaterial;
  constructor(b: Body) {
    this.b = b;
    const t = airTau(b),
      m = Math.max(...t, 1e-6);
    this.mat = new THREE.ShaderMaterial({
      vertexShader: GLOBE_V,
      fragmentShader: GLOBE_F,
      uniforms: {
        uMap: { value: null },
        uSlope: { value: null },
        uBaked: { value: 0 },
        uLit: { value: b.kind === 'star' ? 0 : 1 },
        uRim: { value: b.atm ? 1 : 0 },
        uHue: { value: new THREE.Color(b.hue) },
        uSun: { value: new THREE.Vector3(1, 0, 0) },
        uAir: { value: new THREE.Vector3(t[0] / m, t[1] / m, t[2] / m) },
      },
    });
    this.mesh = new THREE.Mesh((globeGeo ??= globeGeometry(160, 80)), this.mat);
    this.mesh.frustumCulled = false;
  }
  /** Places the globe; `detail` requests its surface maps. */
  place(rel: V3, t: number, sun: V3, detail: boolean, shrink = 1): void {
    this.mesh.position.set(...rel);
    this.mesh.scale.setScalar(this.b.radius * shrink);
    this.mesh.rotation.set(0, 0, rotAngle(this.b, t));
    this.mat.uniforms.uSun.value.set(...sun);
    if (detail && this.b.kind !== 'star') {
      let k = bakes.get(this.b.id);
      if (!k || k.color.userData.body !== this.b) {
        k = new Bake(this.b);
        k.color.userData.body = this.b;
        bakes.set(this.b.id, k);
      }
      if (k.done && !this.mat.uniforms.uBaked.value) {
        this.mat.uniforms.uMap.value = k.color;
        this.mat.uniforms.uSlope.value = k.slope;
        this.mat.uniforms.uBaked.value = 1;
      }
    }
  }
  dispose(): void {
    this.mat.dispose();
  }
}

// ---- Ground near the vessel --------------------------------------------------------

const RINGS = 84,
  SECT = 128,
  TILE = 4096;
const GROUND_V = `${LOG_V}
attribute vec4 tint; varying vec4 vC; varying vec3 vN; varying vec3 vP; varying vec3 vF; varying vec3 vD; varying float vL; uniform vec3 uTile, uBase;
void main(){ vD=position+uBase; vL=length(position); vC=tint; vN=mat3(modelMatrix)*normal; vF=position+uTile; vec4 w=modelMatrix*vec4(position,1.); vP=w.xyz; gl_Position=projectionMatrix*viewMatrix*w;
  #include <logdepthbuf_vertex>
}`;
const GROUND_F = `${LOG_F}
varying vec4 vC; varying vec3 vN; varying vec3 vP; varying vec3 vF; varying vec3 vD; varying float vL;
uniform sampler2D uMap; uniform float uTexel;
uniform vec3 uSun, uSunCol, uSky, uA, uB; uniform float uRad, uTime;
float h3(vec3 p,float n){ p=mod(p,n); p=fract(p*vec3(.1031,.1030,.0973)); p+=dot(p,p.yxz+33.33); return fract((p.x+p.y)*p.z); }
float vn(vec3 p,float n){ vec3 i=floor(p),f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(mix(h3(i,n),h3(i+vec3(1,0,0),n),f.x),mix(h3(i+vec3(0,1,0),n),h3(i+vec3(1,1,0),n),f.x),f.y),mix(mix(h3(i+vec3(0,0,1),n),h3(i+vec3(1,0,1),n),f.x),mix(h3(i+vec3(0,1,1),n),h3(i+vec3(1,1,1),n),f.x),f.y),f.z); }
/* Shadow of a capsule from uA to uB: nearest approach of the sun ray to its axis. */
float shade(vec3 p){
  vec3 u=uSun,v=uB-uA,w=p-uA; float b=dot(u,v),c=dot(v,v),d=dot(u,w),e=dot(v,w),q=c-b*b;
  float s=q<1e-5?0.:clamp((e-b*d)/q,0.,1.); float t=max(dot(uA+v*s-p,u),0.); s=clamp(dot(p+u*t-uA,v)/max(c,1e-5),0.,1.);
  float gap=length(p+u*t-uA-v*s); return smoothstep(uRad*.75-t*.004,uRad*1.05+t*.006,gap);
}
void main(){
  #include <logdepthbuf_fragment>
  vec3 n=normalize(vN); float px=length(fwidth(vF)); vec4 base=vC;
  /* Beyond a few map texels the mesh is coarser than the surface map, so colour comes from the map. */
  float far=uTexel>0.?smoothstep(10.*uTexel,24.*uTexel,vL):0.;
  if(far>0.){
    vec3 q=normalize(vD); float lo=atan(q.y,q.x)/6.2831853+.5, l2=fract(lo+.5)-.5; vec2 uv=vec2(lo,asin(q.z)/3.14159265+.5);
    vec2 gx=vec2(abs(dFdx(lo))<abs(dFdx(l2))?dFdx(lo):dFdx(l2),dFdx(uv.y)), gy=vec2(abs(dFdy(lo))<abs(dFdy(l2))?dFdy(lo):dFdy(l2),dFdy(uv.y));
    /* Two octaves of offset turn texel staircases into natural-looking edges. */
    vec3 k=q*14.*${TW}./100.; vec2 w=vec2(vn(k,8192.),vn(k+31.7,8192.))-.5; k*=2.7; w+=.45*(vec2(vn(k,8192.),vn(k+11.3,8192.))-.5);
    uv+=w*vec2(2.6/max(sqrt(1.-q.z*q.z),.1),5.2)/${TW}.;
    base=mix(base,textureGrad(uMap,uv,gx,gy),far);
  }
  float sea=smoothstep(.45,.55,base.a);
  float g=0.;
  if(px<4.) g+=(vn(vF/4.,1024.)-.5)*(1.-smoothstep(1.,4.,px));
  if(px<32.) g+=(vn(vF/32.,128.)-.5)*(1.-smoothstep(8.,32.,px));
  if(px<256.) g+=(vn(vF/256.,16.)-.5)*.9*(1.-smoothstep(64.,256.,px));
  vec3 c=base.rgb*(1.+g*mix(.55,.12,sea));
  float raw=dot(n,uSun), lit=max(raw,0.)*(uRad>0.?mix(.12,1.,shade(vP)):1.);
  vec3 col=c*(uSunCol*lit+uSky);
  if(sea>0.){
    vec3 v=normalize(cameraPosition-vP), wn=n;
    if(px<9.) wn=normalize(n+.03*(1.-smoothstep(2.,9.,px))*(vec3(vn(vF/9.+uTime*.2,1024.),vn(vF/7.-uTime*.2,1024.),vn(vF/11.,1024.))-.5));
    col+=sea*(uSunCol*pow(max(dot(reflect(-uSun,wn),v),0.),90.)*.8+uSky*.5*pow(1.-max(dot(n,v),0.),4.));
  }
  gl_FragColor=vec4(col,1.);
  #include <colorspace_fragment>
}`;

/** Terrain mesh centred below the vessel; ring spacing grows with distance so it reaches the horizon. */
export class Ground {
  readonly mesh: THREE.Mesh;
  readonly mat: THREE.ShaderMaterial;
  private readonly P = new Float32Array((RINGS * SECT + 1) * 3);
  private readonly C = new Float32Array((RINGS * SECT + 1) * 4);
  private anchor: V3 = [0, 0, 0];
  private body: Body | null = null;
  private alt = 0;
  constructor() {
    const g = new THREE.BufferGeometry(),
      idx: number[] = [];
    for (let j = 0; j < SECT; j++) {
      const k = (j + 1) % SECT;
      idx.push(0, 1 + j, 1 + k);
      for (let i = 0; i < RINGS - 1; i++) {
        const a = 1 + i * SECT + j,
          b = 1 + i * SECT + k;
        idx.push(a, a + SECT, b, b, a + SECT, b + SECT);
      }
    }
    g.setIndex(idx);
    g.setAttribute('position', new THREE.BufferAttribute(this.P, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(this.P.length), 3));
    g.setAttribute('tint', new THREE.BufferAttribute(this.C, 4));
    this.mat = new THREE.ShaderMaterial({
      vertexShader: GROUND_V,
      fragmentShader: GROUND_F,
      uniforms: {
        uTile: { value: new THREE.Vector3() },
        uBase: { value: new THREE.Vector3() },
        uMap: { value: null },
        uTexel: { value: 0 },
        uSun: { value: new THREE.Vector3() },
        uSunCol: { value: new THREE.Color() },
        uSky: { value: new THREE.Color() },
        uA: { value: new THREE.Vector3() },
        uB: { value: new THREE.Vector3() },
        uRad: { value: 0 },
        uTime: { value: 0 },
      },
    });
    this.mesh = new THREE.Mesh(g, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
  }
  /** `r` is the point of interest in inertial axes, `camAlt` the camera height above datum. */
  update(b: Body, r: V3, t: number, camAlt: number): void {
    const f = toFixed(b, r, t),
      alt = Math.max(0, Math.min(len(r) - b.radius, camAlt));
    const moved = this.body === b ? len(sub(norm(f), norm(this.anchor))) * b.radius : Infinity;
    if (moved > 6 + Math.max(0, alt - 80) * 0.12 || camAlt > this.alt * 1.3 || camAlt < this.alt * 0.7 - 20)
      this.build(b, norm(f), camAlt, alt);
    this.mesh.position.set(...sub(toInertial(b, this.anchor, t), r));
    this.mesh.rotation.set(0, 0, rotAngle(b, t));
    this.mesh.visible = true;
    const k = bakes.get(b.id),
      u = this.mat.uniforms,
      ready = !!k?.done && k.color.userData.body === b;
    u.uBase.value.set(...this.anchor);
    u.uMap.value = ready ? k.color : null;
    u.uTexel.value = ready ? (TAU * b.radius) / TW : 0;
  }
  private build(b: Body, c: V3, camAlt: number, alt: number): void {
    this.body = b;
    this.alt = camAlt;
    const e = norm([-c[1], c[0], 1e-12]),
      n = cross(c, e),
      P = this.P,
      C = this.C;
    const reach =
      Math.min(Math.PI * 0.9, Math.acos(b.radius / (b.radius + camAlt)) * 1.05 + Math.acos(b.radius / (b.radius + b.relief + 50)) * 0.8) *
      b.radius;
    const first = 4 + alt * 0.03,
      ratio = Math.pow(reach / first, 1 / (RINGS - 1)),
      h0 = terrain(b, c),
      base = scale(c, b.radius + (b.ocean ? Math.max(0, h0) : h0));
    this.anchor = base;
    const put = (k: number, d: V3): void => {
      const h = terrain(b, d),
        rgb = surfaceColor(b, d, h),
        R = b.radius + (b.ocean ? Math.max(0, h) : h);
      P[k * 3] = d[0] * R - base[0];
      P[k * 3 + 1] = d[1] * R - base[1];
      P[k * 3 + 2] = d[2] * R - base[2];
      const l = lin(rgb);
      C[k * 4] = l[0];
      C[k * 4 + 1] = l[1];
      C[k * 4 + 2] = l[2];
      C[k * 4 + 3] = b.ocean && h <= 0 ? 1 : 0;
    };
    put(0, c);
    for (let i = 0; i < RINGS; i++) {
      const a = (first * ratio ** i) / b.radius,
        ca = Math.cos(a),
        sa = Math.sin(a);
      for (let j = 0; j < SECT; j++) {
        const w = (j / SECT) * TAU,
          x = Math.cos(w) * sa,
          y = Math.sin(w) * sa;
        put(1 + i * SECT + j, norm([c[0] * ca + e[0] * x + n[0] * y, c[1] * ca + e[1] * x + n[1] * y, c[2] * ca + e[2] * x + n[2] * y]));
      }
    }
    const g = this.mesh.geometry;
    g.attributes.position.needsUpdate = g.attributes.tint.needsUpdate = true;
    g.computeVertexNormals();
    const m = (x: number): number => x - Math.floor(x / TILE) * TILE;
    this.mat.uniforms.uTile.value.set(m(base[0]), m(base[1]), m(base[2]));
  }
}
const lin = (c: RGB): RGB => [c[0] ** 2.2, c[1] ** 2.2, c[2] ** 2.2];

// ---- Atmosphere --------------------------------------------------------------------

const AIR_V = `uniform vec3 uX,uY,uZ; varying vec3 vR; void main(){ vR=uZ+position.x*uX+position.y*uY; gl_Position=vec4(position.xy,0.,1.); }`;
const AIR_F = `uniform vec3 uO,uSun,uTau; uniform float uTop,uH,uAlt; varying vec3 vR;
float chap(float m){ m=max(m,0.); return 1./(m+.06/(1.+12.*m)); }
void main(){
  vec3 d=normalize(vR); float b=dot(uO,d),r2=1.+uAlt*(2.+uAlt),D=b*b-r2+uTop*uTop; if(D<0.) discard;
  float q=sqrt(D),s0=max(-b-q,0.),s1=-b+q; if(s1<=0.) discard;
  float c=uAlt*(2.+uAlt),G=b*b-c; float haze=1.; if(b<0.&&G>0.&&c>0.){ s1=min(s1,-b-sqrt(G)); haze=mix(1.,.2,smoothstep(0.,.14,sqrt(G))); }
  if(s1<=s0) discard;
  /* Thinner haze over ground seen steeply keeps terrain readable. */ vec3 T=uTau*haze; bool inside=uAlt<uTop-1.; float od=0.; vec3 L=vec3(0.); const int N=12;
  for(int i=0;i<N;i++){
    float x0=float(i)/float(N),x1=float(i+1)/float(N); if(inside){ x0*=x0; x1*=x1; }
    float ds=(s1-s0)*(x1-x0); vec3 p=uO+d*(s0+(s1-s0)*(x0+x1)*.5); float r=length(p),h=max(r-1.,0.),k=exp(-h/uH),m=dot(p/r,uSun);
    od+=k*ds/uH*.5; float dip=sqrt(2.*h);
    L+=k*ds/uH*exp(-T*(od+k*chap(m+dip*.6)))*smoothstep(-.1,.08,m+dip); od+=k*ds/uH*.5;
  }
  float mu=dot(d,uSun);
  L*=T*(.75*(1.+mu*mu)*1.9+1.*pow(max(mu,0.),24.)+6.*pow(max(mu,0.),600.));
  float a=1.-exp(-max(T.r,max(T.g,T.b))*od*.8);
  gl_FragColor=vec4(vec3(1.)-exp(-L),a);
  #include <colorspace_fragment>
}`;

/** Full-screen scattering pass drawn over planets and under vessels. */
export class Air {
  readonly mesh: THREE.Mesh;
  private readonly mat: THREE.ShaderMaterial;
  constructor() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    const v = (): { value: THREE.Vector3 } => ({ value: new THREE.Vector3() });
    this.mat = new THREE.ShaderMaterial({
      vertexShader: AIR_V,
      fragmentShader: AIR_F,
      depthTest: false,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      uniforms: { uX: v(), uY: v(), uZ: v(), uO: v(), uSun: v(), uTau: v(), uTop: { value: 1 }, uH: { value: 1 }, uAlt: { value: 0 } },
    });
    this.mesh = new THREE.Mesh(g, this.mat);
    this.mesh.frustumCulled = false;
  }
  /** `o` is the camera relative to the body centre. */
  update(b: Body, o: V3, sun: V3, cam: THREE.PerspectiveCamera): void {
    this.mesh.visible = !!b.atm;
    if (!b.atm) return;
    const u = this.mat.uniforms,
      e = cam.matrixWorld.elements,
      ty = Math.tan((cam.fov * Math.PI) / 360),
      tx = ty * cam.aspect;
    u.uX.value.set(e[0] * tx, e[1] * tx, e[2] * tx);
    u.uY.value.set(e[4] * ty, e[5] * ty, e[6] * ty);
    u.uZ.value.set(-e[8], -e[9], -e[10]);
    u.uO.value.set(...scale(o, 1 / b.radius));
    u.uSun.value.set(...sun);
    u.uTau.value.set(...airTau(b));
    u.uTop.value = 1 + b.atm.height / b.radius;
    u.uH.value = b.atm.scale / b.radius;
    u.uAlt.value = (len(o) - b.radius) / b.radius;
  }
}

export interface Light {
  sun: THREE.Color;
  sky: THREE.Color;
  /** 0 night or vacuum, 1 full day at the surface. */ day: number;
}
/** Direct and ambient light at a point relative to a body. */
export function lightAt(b: Body, r: V3, sun: V3): Light {
  const R = len(r),
    alt = Math.max(0, R - b.radius),
    up = scale(r, 1 / R),
    m = dot(up, sun),
    dip = Math.sqrt((2 * alt) / b.radius);
  if (b.kind === 'star') return { sun: new THREE.Color(1, 1, 1), sky: new THREE.Color(0.02, 0.02, 0.025), day: 0 };
  const seen = step(-0.02, 0.02, m + dip),
    tau = airTau(b),
    rho = b.atm && alt < b.atm.height ? Math.exp(-alt / b.atm.scale) : 0;
  const mm = Math.max(0, m + dip * 0.6),
    path = rho * (1 / (mm + 0.06 / (1 + 12 * mm))),
    day = rho * step(-0.12, 0.25, m);
  const s = tau.map((x) => Math.exp(-x * path) * seen * 1.15),
    top = Math.max(...tau, 1e-6),
    k = tau.map((x, i) => [0.075, 0.09, 0.12][i] + day * 0.42 * (0.45 + 0.55 * (x / top)));
  return { sun: new THREE.Color(s[0], s[1], s[2]), sky: new THREE.Color(k[0], k[1], k[2]), day };
}
