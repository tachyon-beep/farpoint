import { DEG, TAU, type V3 } from './vec.ts';
import { PARTS } from './parts.ts';
import type { Craft, VPart } from './types.ts';
import { analyse, crewOf, def, hasProbe, massProps, seats, staticMargin, subtree, topo, type StageReport } from './vessel.ts';

export interface DesignPart {
  id: string;
  part: string;
  /** Parent id; omit for the first (root) part. */ on?: string;
  at?: 'top' | 'bottom' | 'side';
  count?: number;
  /** Azimuth in degrees for side parts. */ angle?: number;
  /** Shift along the parent's axis in metres for side parts, positive towards the nose. */ offset?: number;
  /** Fraction of each resource loaded, 0 to 1. */ fill?: number;
  thrustLimit?: number;
}
export interface Design {
  name: string;
  description?: string;
  parts: DesignPart[];
  stages?: string[][];
  fuelLines?: [string, string][];
}
export interface DesignReport {
  ok: boolean;
  errors: string[];
  warnings: string[];
  summary?: {
    mass: number;
    cost: number;
    crewIncluded: number;
    height: number;
    width: number;
    parts: number;
    crewCapacity: number;
    uncrewedControl: boolean;
    staticMargin: number;
    dvVacTotal: number;
  };
  stages?: StageReport[];
  staging?: string[][];
  /** Controllable craft released on the way, with their own delta-v. */
  payloads?: { released_in_stage: number; parts: string[]; mass: number; dvVac: number }[];
}

const near = (id: string): string => {
  const score = (a: string, b: string): number => {
    let s = 0;
    for (const tok of a.split(/[^a-z0-9]+/)) if (tok && b.includes(tok)) s += tok.length;
    for (const tok of b.split(/[^a-z0-9]+/)) if (tok.length > 2 && a.includes(tok)) s += tok.length;
    return s;
  };
  const q = id.toLowerCase(),
    best = Object.values(PARTS)
      .filter((p) => !p.hidden)
      .map((p) => ({ id: p.id, s: score(q, (p.id + ' ' + p.name + ' ' + p.cat).toLowerCase()) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, 4);
  return best.length ? ` Did you mean ${best.map((b) => b.id).join(', ')}?` : ' Use list_parts to see valid ids.';
};

/** Expands a design into parts. Symmetric copies are named id#1, id#2, ... */
export function build(d: Design, internal = false): { craft: Craft | null; errors: string[] } {
  const errors: string[] = [],
    made = new Map<string, VPart[]>(),
    parts: VPart[] = [];
  if (!Array.isArray(d.parts) || !d.parts.length) return { craft: null, errors: ['Design has no parts.'] };
  if (d.parts.length > 200) errors.push('Design exceeds 200 entries.');
  d.parts.forEach((dp, i) => {
    const pd = PARTS[dp.part];
    if (!dp.id || /[#\s]/.test(dp.id)) {
      errors.push(`Part ${i}: id must be non-empty without spaces or '#'.`);
      return;
    }
    if (made.has(dp.id)) {
      errors.push(`Duplicate part id '${dp.id}'.`);
      return;
    }
    if (!pd || (pd.hidden && !internal)) {
      errors.push(`'${dp.id}': unknown part '${dp.part}'.${near(String(dp.part))}`);
      return;
    }
    const fill = dp.fill ?? 1,
      res: VPart['res'] = {},
      cap: VPart['cap'] = {};
    if (!(fill >= 0 && fill <= 1)) errors.push(`'${dp.id}': fill must be between 0 and 1.`);
    for (const [k, amount] of Object.entries(pd.res ?? {})) {
      cap[k as 'ec'] = amount;
      res[k as 'ec'] = k === 'ore' ? 0 : k === 'ec' || k === 'ablator' ? amount : amount * fill;
    }
    const make = (id: string, parent: string | null, at: VPart['at'], pos: V3, az: number): VPart => ({
      id,
      def: dp.part,
      parent,
      at,
      pos,
      az,
      dir: 1,
      res: { ...res },
      cap: { ...cap },
      temp: 290,
      on: false,
      dep: 0,
      limit: Math.min(1, Math.max(0, dp.thrustLimit ?? 1)),
      crew: [],
      data: [],
      used: false,
    });
    if (i === 0) {
      if (dp.on) errors.push(`'${dp.id}': the first part is the root and cannot have 'on'.`);
      if (pd.radial) errors.push(`'${dp.id}': a radial part cannot be the root.`);
      const p = make(dp.id, null, 'root', [0, 0, 0], 0);
      parts.push(p);
      made.set(dp.id, [p]);
      return;
    }
    const parents = made.get(dp.on ?? '');
    if (!parents) {
      errors.push(`'${dp.id}': parent '${dp.on ?? '(missing)'}' is not defined earlier in the list.`);
      return;
    }
    // The parent itself was refused; its own error says why.
    if (!parents.length) return;
    const at = dp.at ?? (pd.radial || PARTS[parents[0].def].decouple === 'radial' ? 'side' : 'bottom');
    if (!['top', 'bottom', 'side'].includes(at)) {
      errors.push(`'${dp.id}': at must be top, bottom or side.`);
      return;
    }
    if (pd.radial && at !== 'side') {
      errors.push(`'${dp.id}': ${dp.part} mounts only on the side of a part (at: "side").`);
      return;
    }
    if (pd.port && at === 'side') {
      errors.push(`'${dp.id}': docking ports mount only at top or bottom.`);
      return;
    }
    if (pd.decouple === 'self' && at !== 'top') {
      errors.push(`'${dp.id}': a fairing mounts at top.`);
      return;
    }
    const count = dp.count ?? 1;
    if (!Number.isInteger(count) || count < 1 || count > 12) {
      errors.push(`'${dp.id}': count must be an integer from 1 to 12.`);
      return;
    }
    if (count > 1 && at !== 'side') {
      errors.push(`'${dp.id}': count above 1 needs at: "side".`);
      return;
    }
    const reach = (PARTS[parents[0].def].h + pd.h) / 2;
    if (Math.abs(dp.offset ?? 0) > reach + 1e-9) {
      errors.push(`'${dp.id}': offset ${dp.offset} m leaves the side of '${dp.on}'; the limit is +/-${reach.toFixed(2)} m.`);
      return;
    }
    if (parts.length + parents.length * count > 400) {
      errors.push(`'${dp.id}': the design would exceed 400 parts.`);
      return;
    }
    const list: VPart[] = [],
      many = parents.length * count > 1;
    for (const par of parents) {
      const b = def(par);
      if (at !== 'side' && par.at === 'side' && b.radial) {
        errors.push(`'${dp.id}': cannot stack on radial part '${dp.on}'; use at: "side".`);
        break;
      }
      if (at !== 'side' && parts.some((x) => x.parent === par.id && x.at === at)) {
        errors.push(
          `'${dp.id}': the ${at} of '${dp.on}' is already occupied by '${parts.find((x) => x.parent === par.id && x.at === at)!.id}'.`,
        );
        break;
      }
      if ((at === 'top' && par.at === 'bottom') || (at === 'bottom' && par.at === 'top')) {
        errors.push(`'${dp.id}': the ${at} of '${dp.on}' is where it joins its own parent.`);
        break;
      }
      for (let k = 0; k < count; k++) {
        const id = many ? `${dp.id}#${list.length + 1}` : dp.id;
        if (at === 'side') {
          const az =
            par.at === 'side' && count === 1 && dp.angle === undefined
              ? par.az
              : (dp.angle ?? 0) * DEG + (par.at === 'side' ? par.az : 0) + (TAU * k) / count;
          const rad = b.d / 2 + pd.d / 2;
          list.push(
            make(id, par.id, 'side', [par.pos[0] + rad * Math.cos(az), par.pos[1] + rad * Math.sin(az), par.pos[2] + (dp.offset ?? 0)], az),
          );
        } else {
          const p = make(id, par.id, at, [par.pos[0], par.pos[1], par.pos[2] + ((at === 'top' ? 1 : -1) * (b.h + pd.h)) / 2], par.az);
          list.push(p);
        }
      }
    }
    parts.push(...list);
    made.set(dp.id, list);
  });
  const expand = (id: string, where: string): string[] => {
    const l = made.get(id);
    if (l) return l.map((p) => p.id);
    if (parts.some((p) => p.id === id)) return [id];
    errors.push(`${where}: unknown part id '${id}'.`);
    return [];
  };
  const fuelLines: [string, string][] = [];
  for (const [a, b] of d.fuelLines ?? []) {
    const to = expand(b, 'fuelLines');
    for (const x of expand(a, 'fuelLines')) for (const y of to) fuelLines.push([x, y]);
  }
  const craft: Craft = { parts, stages: [], fuelLines, rev: 0 };
  if (d.stages) craft.stages = d.stages.map((s, i) => s.flatMap((id) => expand(id, `stages[${i}]`)));
  else if (!errors.length) craft.stages = autoStage(craft);
  return { craft: errors.length ? null : craft, errors };
}

/** Firing order from the bottom up: boosters with the core, then each decoupler with the engines above it, parachutes last. */
function autoStage(c: Craft): string[][] {
  const t = topo(c),
    depth = new Map<string, number>();
  const walk = (p: VPart, d: number): void => {
    const k = def(p).decouple && def(p).decouple !== 'self' ? d + 1 : d;
    depth.set(p.id, k);
    for (const q of t.kids.get(p.id)!) walk(q, k);
  };
  walk(c.parts[0], 0);
  const max = Math.max(...depth.values()),
    stages: string[][] = [],
    done = new Set<string>();
  const engines = (k: number): string[] =>
    c.parts.filter((p) => def(p).engine && depth.get(p.id) === k && !done.has(p.id)).map((p) => p.id);
  let pending: string[] = [];
  for (let k = max; k >= 0; k--) {
    const decs = c.parts.filter((p) => {
      const m = def(p).decouple;
      return m && m !== 'self' && depth.get(p.id) === k;
    });
    const lit = [...pending, ...engines(k)];
    if (decs.some((p) => def(p).decouple === 'radial')) lit.push(...engines(k - 1));
    lit.forEach((id) => done.add(id));
    if (lit.length) stages.push(lit);
    pending = decs.map((p) => p.id);
  }
  if (pending.length) stages.push(pending);
  const fair = c.parts.filter((p) => def(p).decouple === 'self').map((p) => p.id);
  if (fair.length) stages.splice(Math.min(1, stages.length), 0, fair);
  const chutes = c.parts.filter((p) => def(p).chute).map((p) => p.id);
  if (chutes.length) stages.push(chutes);
  return stages;
}

export const costOf = (c: Craft): number =>
  c.parts.reduce((s, p) => {
    const d = def(p),
      full = p.cap.methalox || p.cap.solid || p.cap.lh2 || p.cap.xenon ? 1 : 0;
    return s + d.cost + full * ((p.res.methalox ?? 0) * 0.05 + (p.res.lh2 ?? 0) * 0.3);
  }, 0);

/** Validates and analyses a design. `crew` seats are filled for the figures; the returned craft is empty. */
export function check(d: Design, crew?: number): DesignReport & { craft?: Craft } {
  const { craft, errors } = build(d);
  if (!craft) return { ok: false, errors, warnings: [] };
  let aboard = crew ?? (hasProbe(craft) ? 0 : 1);
  for (const p of craft.parts)
    while (aboard > 0 && p.crew.length < (def(p).crew ?? 0)) {
      p.crew.push(`seat ${aboard}`);
      aboard--;
    }
  const warnings: string[] = [],
    stages = analyse(craft),
    t = topo(craft),
    mp = massProps(craft),
    n = seats(craft);
  const has = (f: (p: VPart) => unknown): boolean => craft.parts.some(f);
  if (!n && !hasProbe(craft)) errors.push('No crewed or probe command part: the vessel could not be controlled.');
  const staged = new Set(craft.stages.flat());
  const idle = (f: (p: VPart) => unknown, what: string): void => {
    const l = craft.parts.filter((p) => f(p) && !staged.has(p.id));
    if (l.length) warnings.push(`${what} not in any stage: ${l.map((p) => p.id).join(', ')}. Use part_action to operate them.`);
  };
  idle((p) => def(p).engine, 'Engines');
  idle((p) => def(p).chute, 'Parachutes');
  idle((p) => def(p).decouple, 'Decouplers');
  const first = stages.find((s) => s.thrustVac > 0);
  if (!first) warnings.push('No stage produces thrust.');
  else {
    if (stages[0] !== first) warnings.push('The first stage does not ignite an engine.');
    if (first.twrAsl < 1)
      warnings.push(`First stage thrust-to-weight at sea level is ${first.twrAsl.toFixed(2)}: it cannot lift off from Tellus.`);
    else if (first.twrAsl < 1.2)
      warnings.push(`First stage thrust-to-weight at sea level is only ${first.twrAsl.toFixed(2)}; expect large gravity losses.`);
  }
  const dry = (id: string): boolean => {
    const e = def(t.byId.get(id)!).engine;
    return !!e && !craft.parts.some((p) => t.region.get(p.id) === t.region.get(id) && (p.res[e.fuel] ?? 0) > 0);
  };
  if (first && !first.parts.some((id) => (def(t.byId.get(id)!).engine?.gimbal ?? 0) > 0))
    warnings.push(
      'No engine lit at lift-off can swivel, and fins do nothing at low speed: only reaction wheels hold it upright below about 60 m/s.',
    );
  for (const s of stages) {
    for (const id of s.parts)
      if (!def(t.byId.get(id)!).engine && !def(t.byId.get(id)!).decouple && !def(t.byId.get(id)!).chute)
        warnings.push(`Stage ${s.stage}: '${id}' has no staging action.`);
    if (s.thrustVac === 0 && s.parts.some((id) => def(t.byId.get(id)!).engine) && s.parts.some((id) => dry(id)))
      warnings.push(`Stage ${s.stage}: engine has no propellant it can reach. Decouplers block flow.`);
  }
  for (const f of craft.fuelLines)
    if (t.region.get(f[0]) === t.region.get(f[1])) warnings.push(`Fuel line ${f[0]} -> ${f[1]} joins parts that already share propellant.`);
  const margin = staticMargin(craft),
    steer = t.engines.some((e) => def(e).engine!.gimbal > 0 && craft.stages[0]?.includes(e.id)) || t.fins.some((f) => def(f.p).fin!.steer);
  if (first && first.twrAsl > 1 && margin < 0)
    warnings.push(
      `Aerodynamically unstable at launch: centre of pressure is ${(-margin).toFixed(1)} m ahead of the centre of mass. ${steer ? 'Active steering may hold it at small angles of attack;' : 'There is no gimbal or steering fin on the first stage;'} add fins at the bottom.`,
    );
  if (n) {
    if (!has((p) => def(p).chute)) warnings.push('Crewed but has no parachute.');
    if (!has((p) => def(p).shield)) warnings.push('Crewed but has no heat shield: orbital re-entry would destroy it.');
  }
  if (!n && !has((p) => def(p).antenna))
    warnings.push('Uncrewed without an antenna: control range is only about 35,000 km from the ground network.');
  if (!has((p) => def(p).solar || def(p).gen)) warnings.push('No power generation: charge will run out on long flights.');
  const lines = craft.parts.filter((p) => !p.parent).length;
  if (lines !== 1) errors.push('Internal error: design is not a single tree.');
  const payloads: NonNullable<DesignReport['payloads']> = [];
  let main: Craft = { ...craft, parts: craft.parts.map((p) => ({ ...p })), stages: craft.stages.map((s) => [...s]) };
  craft.stages.forEach((ids, i) => {
    for (const id of ids) {
      const p = main.parts.find((x) => x.id === id);
      if (!p || !def(p).decouple) continue;
      const gone = new Set(subtree(main, id)),
        out = main.parts.filter((x) => gone.has(x)),
        own = new Set(out.map((x) => x.id));
      main = { ...main, parts: main.parts.filter((x) => !gone.has(x)), rev: main.rev + 1 };
      if (!out.some((x) => def(x).probe || def(x).crew)) continue;
      const c: Craft = {
        parts: out,
        fuelLines: craft.fuelLines,
        rev: 0,
        stages: craft.stages.slice(i + 1).map((s) => s.filter((x) => own.has(x))),
      };
      for (const x of out) if (ids.includes(x.id) && def(x).engine) x.on = true;
      payloads.push({
        released_in_stage: i + 1,
        parts: out.map((x) => x.id),
        mass: massProps(c).m,
        dvVac: analyse(c, true).reduce((s, x) => s + x.dvVac, 0),
      });
    }
  });
  const off = Math.hypot(mp.com[0], mp.com[1]);
  if (off > 0.02 * Math.max(1, t.maxR))
    warnings.push(
      `Centre of mass is ${(off * 100).toFixed(0)} cm off the axis: thrust will turn the vehicle. Balance side parts (count: 2 or more).`,
    );
  const legs = craft.parts.filter((p) => def(p).leg && !def(p).wheel);
  if (legs.length) {
    const foot = Math.min(...legs.map((p) => p.pos[2] - def(p).leg!.reach)),
      host = t.region.get(legs[0].id),
      low = craft.parts
        .filter((p) => def(p).engine && t.region.get(p.id) === host)
        .map((p) => ({ id: p.id, z: p.pos[2] - def(p).h / 2 }))
        .sort((a, b) => a.z - b.z)[0];
    if (low && low.z < foot)
      warnings.push(
        `Deployed legs end ${(foot - low.z).toFixed(2)} m above the bottom of '${low.id}': the engine touches down first. Lower the legs or use longer ones.`,
      );
    if (legs.length < 3) warnings.push('Fewer than three legs cannot support a landing.');
  }
  const width = 2 * t.maxR,
    seated = crewOf(craft).length;
  for (const p of craft.parts) p.crew = [];
  return {
    ok: !errors.length,
    errors,
    warnings,
    craft,
    staging: craft.stages,
    stages,
    ...(payloads.length ? { payloads } : {}),
    summary: {
      mass: mp.m,
      cost: Math.round(costOf(craft)),
      crewIncluded: seated,
      height: t.topZ - t.bottomZ,
      width,
      parts: craft.parts.length,
      crewCapacity: n,
      uncrewedControl: hasProbe(craft),
      staticMargin: margin,
      dvVacTotal: stages.reduce((s, x) => s + x.dvVac, 0),
    },
  };
}
export { crewOf };
