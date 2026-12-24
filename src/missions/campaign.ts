import { angleBetween, DEG } from '../core/vec.ts';
import { latLonDir, terrain } from '../core/bodies.ts';
import { DAY } from '../core/environment.ts';
import { hash01 } from '../core/rng.ts';
import type { Sim } from '../core/sim.ts';
import type { Craft, Universe, Vessel, VPart } from '../core/types.ts';
import { bodyOf, orbitOf } from '../core/telemetry.ts';
import type { Resource } from '../core/parts.ts';
import { crewOf, def } from '../core/vessel.ts';
import { placeInOrbit } from './setup.ts';

export interface Contract {
  id: number;
  type: 'satellite' | 'science' | 'passengers' | 'site' | 'rescue' | 'delivery' | 'relay';
  title: string;
  brief: string;
  params: Record<string, number | string>;
  reward: number;
  penalty: number;
  rep: number;
  days: number;
  state: 'offered' | 'active' | 'done' | 'failed' | 'expired';
  expires: number;
  accepted?: number;
  closed?: number;
  deadline?: number;
}
export interface Campaign {
  rep: number;
  contracts: Contract[];
  tech: string[];
  sciSpent: number;
  nextOffer: number;
  count: number;
  upkeepTo: number;
  checked: number;
}

/** Daily cost of running the agency. */
export const UPKEEP = 100;
export const AGENCY_STATION = 'agency';

export const TECH: Record<string, { cost: number; needs: string[]; parts: string[]; about: string }> = {
  propulsion: { cost: 18, needs: [], parts: ['tank-m-4000', 'srb-l', 'eng-spike', 'eng-side'], about: 'Longer tanks and boosters' },
  landing: { cost: 22, needs: [], parts: ['leg-s', 'leg-m', 'leg-l', 'can-1', 'can-2'], about: 'Legs and lander cabins' },
  docking: {
    cost: 25,
    needs: [],
    parts: ['dock-s', 'dock-m', 'claw', 'rcs-quad', 'mono-s', 'mono-m', 'wheel-s', 'wheel-m', 'wheel-l'],
    about: 'Rendezvous hardware',
  },
  electronics: {
    cost: 28,
    needs: [],
    parts: ['ant-m', 'relay-s', 'solar-m', 'gravimeter', 'spectrometer', 'seismometer', 'probe-m', 'probe-l'],
    about: 'Relays, better probes and instruments',
  },
  heavy: {
    cost: 55,
    needs: ['propulsion'],
    parts: [
      'tank-l-4000',
      'tank-l-8000',
      'tank-l-16000',
      'tank-l-32000',
      'eng-skip',
      'eng-zephyr',
      'eng-main',
      'dec-l',
      'srb-x',
      'nose-l',
      'fairing-l',
      'adapter-ml',
    ],
    about: '2.5 m rockets',
  },
  habitation: {
    cost: 45,
    needs: ['landing'],
    parts: ['pod-3', 'cabin-2', 'supplies-s', 'supplies-m', 'recycler', 'shelter', 'shield-l', 'chute-big'],
    about: 'Three-seat capsule and long stays',
  },
  deepspace: {
    cost: 70,
    needs: ['electronics'],
    parts: ['ant-l', 'relay-l', 'rtg', 'solar-l', 'materials', 'scanner'],
    about: 'Interplanetary power and radio',
  },
  industry: {
    cost: 80,
    needs: ['landing', 'electronics'],
    parts: ['drill', 'ore-tank', 'refinery', 'fuelcell', 'wheel-rover'],
    about: 'Local resources and rovers',
  },
  superheavy: {
    cost: 140,
    needs: ['heavy'],
    parts: ['tank-x-36000', 'tank-x-72000', 'eng-rhea', 'eng-mammoth', 'dec-x', 'adapter-lx'],
    about: '3.75 m rockets',
  },
  advanced: {
    cost: 150,
    needs: ['deepspace'],
    parts: ['eng-nuclear', 'eng-ion', 'lh2-m', 'lh2-l', 'xenon-s'],
    about: 'Nuclear and electric propulsion',
  },
};
const LOCK = new Map(Object.entries(TECH).flatMap(([t, x]) => x.parts.map((p) => [p, t] as const)));
export const lockOf = (u: Universe, part: string): string | null => {
  const t = LOCK.get(part);
  return u.campaign && t && !u.campaign.tech.includes(t) ? t : null;
};
export function lockedParts(u: Universe, c: Craft): string[] {
  const l = new Map<string, string>();
  for (const p of c.parts) {
    const t = lockOf(u, p.def);
    if (t) l.set(p.def, t);
  }
  return [...l].map(([p, t]) => `${p} (research ${t})`);
}
export const funds = (u: Universe): number => u.mission.budget - (u.spent - u.recovered);

export const newCampaign = (): Campaign => ({
  rep: 0,
  contracts: [],
  tech: [],
  sciSpent: 0,
  nextOffer: 0,
  count: 0,
  upkeepTo: 0,
  checked: -1,
});

const k = (n: number): string => `${Math.round(n / 1000)} km`;
const PLACE: Record<string, string> = {
  'tellus:space': 'above 70 km',
  'tellus:orbit': 'into orbit of Tellus',
  luma: 'into the sphere of influence of Luma',
  'luma:landed': 'to the surface of Luma',
  'pip:landed': 'to the surface of Pip',
};
/** Draws one contract offer suited to the agency's reputation. */
function draft(s: Sim, c: Campaign): Contract {
  const u = s.u,
    id = ++c.count,
    r = (key: string): number => hash01(u.sys.seed, `contract/${id}/${key}`),
    level = c.rep < 8 ? 0 : c.rep < 25 ? 1 : c.rep < 55 ? 2 : 3;
  const round = (n: number, to = 100): number => Math.round(n / to) * to;
  const make = (
    type: Contract['type'],
    title: string,
    brief: string,
    params: Contract['params'],
    reward: number,
    rep: number,
    days: number,
  ): Contract => ({
    id,
    type,
    title,
    brief,
    params,
    reward: round(reward * (0.9 + 0.3 * r('pay'))),
    penalty: round(reward * 0.2),
    rep,
    days: Math.round(days),
    state: 'offered',
    expires: u.ut + (6 + 6 * r('exp')) * DAY,
  });
  const sat = (): Contract => {
    const pe = round(90e3 + r('pe') * (level ? 2.6e6 : 5e5), 5000),
      ap = round(pe + (r('ecc') < 0.5 ? 0 : r('ap') * 1.5e6), 5000),
      inc = level && r('i') < 0.6 ? Math.round(r('inc') * 90) : 0;
    return make(
      'satellite',
      'Satellite deployment',
      `Place a new uncrewed satellite with power and a radio link in orbit of Tellus: periapsis ${k(pe)}, apoapsis ${k(ap)} (each within 8%, at least 10 km), inclination ${inc} deg within 3.`,
      { body: 'tellus', pe, ap, inc },
      17000 + (ap / 1e6) * 4000 + inc * 130,
      4 + level,
      25,
    );
  };
  const ride = (place: string, reward: number, rep: number, days: number): Contract => {
    const n = place === 'tellus:space' ? 1 + Math.floor(r('n') * 3) : 1 + Math.floor(r('n') * 2);
    return make(
      'passengers',
      'Passenger flights',
      `Take ${n} crew in total ${PLACE[place]} and recover them alive. Several flights may be used; only flights launched after acceptance count.`,
      { place, count: n },
      reward * (0.55 + 0.45 * n),
      rep,
      days,
    );
  };
  const data = (body: string, amount: number, per: number, days: number): Contract =>
    make(
      'science',
      `Research at ${u.sys.bodies[body].name}`,
      `Earn ${amount} science from ${u.sys.bodies[body].name} (any situation, transmitted or returned) after acceptance.`,
      { body, amount },
      amount * per,
      3 + level,
      days,
    );
  const site = (body: string, reward: number, days: number): Contract => {
    let lat = 0,
      lon = 0;
    for (let i = 0; i < 40; i++) {
      lat = (r('lat' + i) - 0.5) * 30;
      lon = body === 'tellus' ? 10 + r('lon' + i) * 36 : (r('lon' + i) - 0.5) * 360;
      if (!u.sys.bodies[body].ocean || terrain(u.sys.bodies[body], latLonDir(lat, lon)) > 20) break;
    }
    return make(
      'site',
      `Site visit on ${u.sys.bodies[body].name}`,
      `Land a vessel upright within ${body === 'tellus' ? 60 : 40} km of latitude ${lat.toFixed(1)}, longitude ${lon.toFixed(1)} on ${u.sys.bodies[body].name}.`,
      { body, lat: +lat.toFixed(1), lon: +lon.toFixed(1), range: body === 'tellus' ? 60e3 : 40e3 },
      reward,
      3 + level,
      days,
    );
  };
  const rescue = (): Contract => {
    const names = ['Nova', 'Oslo', 'Pia', 'Quin', 'Rafi', 'Suri', 'Tove', 'Uma', 'Vik', 'Wren', 'Xan', 'Yara', 'Zeno'],
      name = names.find((n) => !(n in u.crew) && !c.contracts.some((x) => x.params.name === n)) ?? `Crew-${id}`;
    return make(
      'rescue',
      'Crew rescue',
      `${name} is stranded in a powerless capsule in low orbit of Tellus. Bring ${name} home. The capsule appears once you accept.`,
      {
        name,
        pe: round(95e3 + r('pe') * 8e4, 1000),
        ap: round(18e4 + r('ap') * 2e5, 1000),
        inc: Math.round(r('i') * (level > 1 ? 15 : 4)),
      },
      34000,
      8,
      25,
    );
  };
  const deliver = (): Contract => {
    const what = r('w') < 0.5 ? 'supplies' : 'methalox',
      kg = what === 'supplies' ? round(150 + r('kg') * 450, 50) : round(800 + r('kg') * 2500, 100);
    return make(
      'delivery',
      `Station ${what}`,
      `Raise the ${what} aboard the agency station (vessel id "${AGENCY_STATION}", 150 km equatorial orbit, port size M) by ${kg} kg.`,
      { what, kg },
      24000 + kg * (what === 'supplies' ? 14 : 5),
      6,
      30,
    );
  };
  const relay = (): Contract => {
    const body = level > 2 && r('b') < 0.4 ? 'pip' : 'luma';
    return make(
      'relay',
      `Relay at ${u.sys.bodies[body].name}`,
      `Put a vessel with a relay antenna into stable orbit of ${u.sys.bodies[body].name}.`,
      { body },
      body === 'pip' ? 60000 : 46000,
      8,
      45,
    );
  };
  const menu: (() => Contract)[] = [
    [
      sat,
      () => ride('tellus:space', 8500, 2, 15),
      () => data('tellus', 8 + Math.round(r('a') * 8), 520, 20),
      () => site('tellus', 9000, 20),
    ],
    [
      sat,
      sat,
      () => ride('tellus:orbit', 23000, 5, 25),
      () => data('tellus', 15 + Math.round(r('a') * 15), 480, 25),
      rescue,
      () => data('luma', 25 + Math.round(r('a') * 25), 620, 40),
    ],
    [
      sat,
      rescue,
      deliver,
      relay,
      () => ride('luma', 62000, 10, 40),
      () => data('luma', 50 + Math.round(r('a') * 60), 480, 45),
      () => site('luma', 60000, 45),
    ],
    [
      deliver,
      relay,
      () => ride('luma:landed', 125000, 16, 60),
      () => ride('pip:landed', 150000, 20, 80),
      () => data('pip', 80 + Math.round(r('a') * 80), 750, 80),
      () => site('luma', 60000, 45),
      () => data('rusk', 60, 1500, 900),
    ],
  ][level];
  return menu[Math.floor(r('type') * menu.length)]();
}

const craft = (u: Universe): Vessel[] => u.vessels.filter((v) => v.kind === 'craft');
const near = (x: number, goal: number): boolean => Math.abs(x - goal) <= Math.max(10e3, goal * 0.08);
/** Progress towards a contract; done is final. */
export function progress(s: Sim, c: Contract): { done: boolean; note: string } {
  const u = s.u,
    p = c.params,
    since = c.accepted ?? Infinity,
    fresh = (v: Vessel): boolean => v.launched !== null && v.launched >= since && !v.parts.some((q) => q.tag);
  switch (c.type) {
    case 'satellite': {
      const l = craft(u).filter((v) => fresh(v) && v.body === p.body && !v.ground && !crewOf(v).length && v.throttle === 0),
        b = u.sys.bodies[p.body as string];
      const hit = l.some((v) => {
        const o = orbitOf(u, v);
        return (
          near(o.pe - b.radius, p.pe as number) &&
          near(o.ap - b.radius, p.ap as number) &&
          Math.abs(o.inc / DEG - (p.inc as number)) < 3 &&
          v.link.ok &&
          v.parts.some((x) => def(x).solar || def(x).gen)
        );
      });
      return { done: hit, note: `${l.length} candidate satellite(s) in flight` };
    }
    case 'science': {
      // Results count once: contracts for the same body collect one after another.
      const twins = u.campaign!.contracts.filter(
          (q) =>
            q !== c &&
            q.type === 'science' &&
            q.params.body === p.body &&
            q.accepted !== undefined &&
            (q.accepted < since || (q.accepted === since && q.id < c.id)),
        ),
        first = twins.find((q) => q.state === 'active');
      if (first) return { done: false, note: `collects after contract ${first.id}, which needs science from the same body` };
      const from = Math.max(since, ...twins.map((q) => q.closed ?? 0)),
        name = `, ${u.sys.bodies[p.body as string].name} `,
        got = u.science.log.reduce((n, l) => n + (l.ut >= since && l.ut >= from && l.title.includes(name) ? l.value : 0), 0);
      return { done: got >= (p.amount as number), note: `${got.toFixed(1)} of ${p.amount} science` };
    }
    case 'passengers': {
      const n = u.recoveries
        .filter((r) => r.launched >= since)
        .reduce((x, r) => x + r.crew.filter((q) => r.been[q]?.[p.place as string] >= since).length, 0);
      return { done: n >= (p.count as number), note: `${n} of ${p.count} carried` };
    }
    case 'site': {
      const b = u.sys.bodies[p.body as string],
        goal = latLonDir(p.lat as number, p.lon as number),
        down = craft(u).filter((v) => v.body === b.id && v.ground && fresh(v) && v.visited.includes(b.id + ':landed')),
        d = Math.min(Infinity, ...down.filter((v) => !v.ground!.tipped).map((v) => angleBetween(v.ground!.dir, goal) * b.radius));
      return {
        done: d < (p.range as number),
        note: Number.isFinite(d)
          ? `nearest landing ${k(d)} away`
          : down.length
            ? `${down[0].name} landed but tipped over; it must stand upright`
            : 'no upright landing yet',
      };
    }
    case 'rescue':
      return { done: u.crew[p.name as string]?.status === 'recovered', note: u.crew[p.name as string]?.status ?? 'waiting' };
    case 'delivery': {
      const have = stock(u, p.what as 'supplies');
      return {
        done: have >= (p.base as number) + (p.kg as number) - 1,
        note: `${Math.max(0, have - (p.base as number)).toFixed(0)} of ${p.kg} kg in the station's own stores`,
      };
    }
    case 'relay':
      return {
        done: craft(u).some(
          (v) =>
            fresh(v) &&
            v.body === p.body &&
            !v.ground &&
            v.parts.some((x) => def(x).antenna?.relay) &&
            (() => {
              const o = orbitOf(u, v),
                b = bodyOf(u, v);
              return o.pe > b.radius + b.relief && o.ap < b.soi;
            })(),
        ),
        note: 'relay not in place',
      };
  }
}

/** Parts supplied with the agency station, wherever it is docked. */
const station = (u: Universe): VPart[] => craft(u).flatMap((v) => v.parts.filter((q) => q.tag === AGENCY_STATION));
const stock = (u: Universe, what: Resource): number => station(u).reduce((n, q) => n + (q.res[what] ?? 0), 0);

export function accept(s: Sim, id: number): Contract | string {
  const u = s.u,
    c = u.campaign!,
    x = c.contracts.find((q) => q.id === id);
  if (!x) return `No contract ${id}.`;
  if (x.state === 'offered' && u.ut >= x.expires) return `The offer of contract ${id} has expired.`;
  if (x.state !== 'offered') return `Contract ${id} is ${x.state}.`;
  if (c.contracts.filter((q) => q.state === 'active').length >= 6) return 'At most six contracts may be active.';
  x.state = 'active';
  x.accepted = u.ut;
  x.deadline = u.ut + x.days * DAY;
  if (x.type === 'rescue') {
    const name = x.params.name as string;
    u.crew[name] = { name, status: 'available', role: 'pilot' };
    placeInOrbit(
      s,
      {
        name: `${name} capsule`,
        parts: [
          { id: 'cap', part: 'can-1' },
          { id: 'box', part: 'supplies-s', on: 'cap', at: 'side' },
        ],
      },
      {
        id: `lost-${id}`,
        body: 'tellus',
        pe: x.params.pe as number,
        ap: x.params.ap as number,
        inc: x.params.inc as number,
        lan: (id * 77) % 360,
        phase: (id * 131) % 360,
        crew: [name],
      },
    );
  }
  if (x.type === 'delivery') {
    if (!station(u).length)
      placeInOrbit(
        s,
        {
          name: 'Agency Station',
          parts: [
            { id: 'hub', part: 'probe-m' },
            { id: 'port', part: 'dock-m', on: 'hub', at: 'top' },
            { id: 'store', part: 'supplies-m', on: 'hub', fill: 0 },
            { id: 'tank', part: 'tank-m-4000', on: 'store', fill: 0 },
            { id: 'panel', part: 'solar-m', on: 'tank', at: 'side', count: 4 },
            { id: 'ant', part: 'ant-s', on: 'hub', at: 'side' },
          ],
        },
        { id: AGENCY_STATION, body: 'tellus', pe: 149e3, ap: 151e3, phase: 200 },
      );
    // The station has used some of its stock: there is always room for the delivery.
    const what = x.params.what as Resource;
    for (const q of station(u))
      if (q.cap[what]) q.res[what] = Math.min(q.res[what] ?? 0, Math.max(0, q.cap[what]! - (x.params.kg as number)));
    x.params.base = stock(u, what);
  }
  s.event(null, 'contract', `Accepted contract ${id}: ${x.title}, due UT ${x.deadline.toFixed(0)}.`);
  return x;
}
export function abandon(s: Sim, id: number): string {
  const x = s.u.campaign!.contracts.find((q) => q.id === id && q.state === 'active');
  if (!x) return `No active contract ${id}.`;
  fail(s, x, 'abandoned');
  return `Contract ${id} abandoned: ${x.penalty} funds penalty.`;
}
function fail(s: Sim, x: Contract, why: string): void {
  const c = s.u.campaign!;
  x.state = 'failed';
  x.closed = s.u.ut;
  if (x.type === 'rescue') {
    // Someone else takes over the rescue.
    const v = s.u.vessels.find((q) => q.id === `lost-${x.id}`),
      name = x.params.name as string;
    if (v && crewOf(v).includes(name)) {
      s.remove(v);
      delete s.u.crew[name];
    }
  }
  s.u.mission.budget -= x.penalty;
  c.rep = Math.max(0, c.rep - x.rep);
  s.event(null, 'contract_failed', `Contract ${x.id} (${x.title}) ${why}: -${x.penalty} funds, reputation ${c.rep}.`, true);
}

/** Advances finances, offers and contract checks. */
export function campaignStep(s: Sim, now = false): void {
  const u = s.u,
    c = u.campaign!;
  if (u.ut > c.upkeepTo) {
    u.mission.budget -= ((u.ut - c.upkeepTo) / DAY) * UPKEEP;
    c.upkeepTo = u.ut;
  }
  if (u.ut >= c.nextOffer) {
    for (const x of c.contracts) if (x.state === 'offered' && u.ut >= x.expires) x.state = 'expired';
    while (c.contracts.filter((x) => x.state === 'offered').length < 5) c.contracts.push(draft(s, c));
    c.contracts = c.contracts.filter((x) => x.state !== 'expired');
    c.nextOffer = Math.floor(u.ut / (4 * DAY) + 1) * 4 * DAY;
  }
  if (!now && u.ut - c.checked < 2 && u.ut !== c.checked) return;
  c.checked = u.ut;
  for (const x of c.contracts) {
    if (x.state !== 'active') continue;
    if (progress(s, x).done) {
      x.state = 'done';
      x.closed = u.ut;
      u.mission.budget += x.reward;
      c.rep += x.rep;
      s.event(null, 'contract_done', `Contract ${x.id} (${x.title}) complete: +${x.reward} funds, reputation ${c.rep}.`, true);
    } else if (u.ut > x.deadline!) fail(s, x, 'missed its deadline');
  }
}
export function research(s: Sim, id: string): string | null {
  const u = s.u,
    c = u.campaign!,
    t = Object.hasOwn(TECH, id) ? TECH[id] : null,
    have = u.science.total - c.sciSpent;
  if (!t) return `No research '${id}'. Available: ${Object.keys(TECH).join(', ')}.`;
  if (c.tech.includes(id)) return `${id} is already known.`;
  const miss = t.needs.filter((n) => !c.tech.includes(n));
  if (miss.length) return `${id} needs ${miss.join(', ')} first.`;
  if (have < t.cost) return `${id} costs ${t.cost} science; ${have.toFixed(1)} available.`;
  c.sciSpent += t.cost;
  c.tech.push(id);
  s.event(null, 'research', `Research complete: ${id} unlocks ${t.parts.join(', ')}.`);
  return null;
}
