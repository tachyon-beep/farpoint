import { angleBetween, DEG, len, sub } from '../core/vec.ts';
import { orbitInfo } from '../core/orbit.ts';
import { bodyState } from '../core/bodies.ts';
import type { Sim } from '../core/sim.ts';
import type { Vessel } from '../core/types.ts';
import { crewOf, def } from '../core/vessel.ts';
import { altitude, bodyOf, orbitOf } from '../core/telemetry.ts';
import type { Mission } from './types.ts';
import { CONTINGENCY } from './library2.ts';
import { predict } from '../core/predict.ts';
import { conicOf } from '../core/planner.ts';
import { placeInOrbit } from './setup.ts';

const DAY = 21549;
const craft = (s: Sim): Vessel[] => s.u.vessels.filter((v) => v.kind === 'craft');
const any = (s: Sim, f: (v: Vessel) => boolean): boolean => craft(s).some(f);
const flag = (s: Sim, k: string): boolean => k in s.u.flags;
const orbits = (s: Sim, v: Vessel, body: string): boolean => {
  if (v.body !== body || v.ground) return false;
  const b = bodyOf(s.u, v),
    o = orbitOf(s.u, v);
  return o.pe - b.radius > (b.atm?.height ?? b.relief) && o.ap < b.soi;
};
const alt = (s: Sim, v: Vessel): { pe: number; ap: number; inc: number; period: number; ecc: number } => {
  const b = bodyOf(s.u, v),
    o = orbitOf(s.u, v);
  return { pe: o.pe - b.radius, ap: o.ap - b.radius, inc: o.inc / DEG, period: o.period, ecc: o.ecc };
};
const science = (s: Sim, body: string, sit?: string, since = 0): number =>
  s.u.science.log.reduce(
    (n, l) => n + (l.ut >= since && l.title.includes(`, ${s.u.sys.bodies[body].name} `) && (!sit || l.title.includes(sit)) ? l.value : 0),
    0,
  );
const hasRelay = (v: Vessel): boolean => v.parts.some((p) => def(p).antenna?.relay);
const lost = (s: Sim): number => Object.values(s.u.crew).filter((c) => c.status === 'lost').length;
const allHome = (s: Sim): boolean => lost(s) === 0 && !Object.values(s.u.crew).some((c) => c.status === 'aboard');
const STATION = 'station',
  STRANDED = 'stranded',
  CRIPPLE = 'odyssey';

export const MISSIONS: Mission[] = [
  {
    id: 'sandbox',
    title: 'Sandbox',
    tier: 0,
    crewed: false,
    budget: 1e9,
    deadline: 1e10,
    par: { cost: 1, time: 1 },
    brief: 'No objectives and an effectively unlimited budget. Checkpoints are enabled (save_checkpoint, load_checkpoint).',
    hints: [],
    objectives: [],
  },
  {
    id: 'hop',
    title: 'First Hop',
    tier: 1,
    crewed: true,
    budget: 12000,
    deadline: 2 * DAY,
    par: { cost: 1200, time: 900 },
    brief: 'Launch one crew member above 20 km and bring them back alive. Recover the vessel after landing.',
    hints: ['Parachutes open automatically once armed, when speed allows.', 'The mission is complete only after recover_vessel.'],
    objectives: [
      {
        id: 'altitude',
        text: 'A crewed vessel exceeds 20 km altitude',
        points: 40,
        check: (s) => any(s, (v) => crewOf(v).length > 0 && altitude(s.u, v) > 20000),
      },
      {
        id: 'home',
        text: 'Crew recovered alive after the flight',
        points: 60,
        check: (s) => s.u.flags['crew_returned:tellus'] > s.u.mission.done.altitude && lost(s) === 0,
      },
    ],
  },
  {
    id: 'space',
    title: 'Edge of Space',
    tier: 1,
    crewed: true,
    budget: 20000,
    deadline: 3 * DAY,
    par: { cost: 3000, time: 1200 },
    brief: 'Send a crew member above the atmosphere (70 km), perform an EVA report or crew report in space, and return them safely.',
    hints: ['Use the crew tool for reports. Reports stay aboard and count when the capsule is recovered, or can be transmitted.'],
    objectives: [
      {
        id: 'space',
        text: 'A crewed vessel exceeds 70 km altitude',
        points: 35,
        check: (s) => any(s, (v) => crewOf(v).length > 0 && altitude(s.u, v) > 70000),
      },
      {
        id: 'report',
        text: 'Earn science from a report made in space',
        points: 20,
        check: (s) => s.u.science.log.some((l) => /report, Tellus space/.test(l.title)),
      },
      {
        id: 'home',
        text: 'Crew recovered alive after reaching space',
        points: 45,
        check: (s) => flag(s, 'crew_returned:tellus:space') && lost(s) === 0,
      },
    ],
  },
  {
    id: 'orbit',
    title: 'Artificial Moon',
    tier: 2,
    crewed: false,
    budget: 25000,
    deadline: 3 * DAY,
    par: { cost: 7000, time: 2500 },
    brief: 'Place an uncrewed satellite in a circular equatorial orbit of Tellus at 100 km: periapsis and apoapsis both within 90-110 km.',
    hints: ['Orbital speed at 100 km is about 2246 m/s; reaching it costs about 3400 m/s including losses.'],
    objectives: [
      {
        id: 'orbit',
        text: 'Any stable orbit of Tellus (periapsis above 70 km)',
        points: 50,
        check: (s) => any(s, (v) => orbits(s, v, 'tellus')),
      },
      {
        id: 'target',
        text: 'Uncrewed orbit within 90-110 km, inclination under 2 deg',
        points: 40,
        check: (s) =>
          any(s, (v) => {
            if (!orbits(s, v, 'tellus') || crewOf(v).length || v.throttle > 0) return false;
            const a = alt(s, v);
            return a.pe > 90000 && a.ap < 110000 && a.inc < 2;
          }),
      },
      {
        id: 'power',
        text: 'The satellite in the target orbit generates power and has a link',
        points: 10,
        check: (s) =>
          'target' in s.u.mission.done &&
          any(
            s,
            (v) =>
              orbits(s, v, 'tellus') &&
              !crewOf(v).length &&
              v.link.ok &&
              v.parts.some((p) => (def(p).solar && (!def(p).deploys || p.dep)) || def(p).gen),
          ),
      },
    ],
  },
  {
    id: 'crew-orbit',
    title: 'Round Trip',
    tier: 2,
    crewed: true,
    budget: 35000,
    deadline: 4 * DAY,
    par: { cost: 9000, time: 6000 },
    brief:
      'Put a crew member in a stable orbit of Tellus, then return them alive. Bonus for landing within 100 km of the launch site (latitude 0, longitude 0).',
    hints: [
      'Re-entry from orbit needs a heat shield pointed forward: hold surface_retrograde.',
      'A periapsis near 30 km gives a survivable entry.',
      'Separate everything below the heat shield before entry.',
    ],
    objectives: [
      {
        id: 'orbit',
        text: 'Crewed stable orbit of Tellus',
        points: 45,
        check: (s) => any(s, (v) => crewOf(v).length > 0 && orbits(s, v, 'tellus')),
      },
      {
        id: 'home',
        text: 'Crew recovered alive after orbiting',
        points: 45,
        check: (s) => flag(s, 'crew_returned:tellus:orbit') && lost(s) === 0,
      },
      {
        id: 'precision',
        text: 'Crewed landing within 100 km of the launch site after orbit',
        points: 10,
        check: (s) =>
          any(s, (v) => {
            if (!v.ground || !crewOf(v).length || !v.visited.includes('tellus:orbit') || v.body !== 'tellus') return false;
            const w = s.where(v);
            return Math.hypot(w.lat, w.lon) * DEG * 600e3 < 100e3;
          }),
      },
    ],
  },
  {
    id: 'sync',
    title: 'Standing Watch',
    tier: 3,
    crewed: false,
    budget: 40000,
    deadline: 12 * DAY,
    par: { cost: 11000, time: 3 * DAY },
    brief:
      'Deliver a relay satellite (with a relay antenna) to a stationary orbit: period equal to one Tellus rotation (21549 s) within 0.5%, eccentricity under 0.01, inclination under 1 degree, and hovering within 15 degrees of longitude 0.',
    hints: [
      'Stationary orbit radius is about 3463 km from the centre of Tellus.',
      'To shift longitude, stay in a slightly shorter or longer orbit for some revolutions.',
    ],
    objectives: [
      {
        id: 'high',
        text: 'Relay satellite with apoapsis above 2800 km altitude',
        points: 25,
        check: (s) => any(s, (v) => hasRelay(v) && v.body === 'tellus' && alt(s, v).ap > 2.8e6 && alt(s, v).pe > 70000),
      },
      {
        id: 'sync',
        text: 'Period within 0.5%, eccentricity under 0.01, inclination under 1 deg',
        points: 45,
        check: (s) =>
          any(s, (v) => {
            if (!hasRelay(v) || !orbits(s, v, 'tellus')) return false;
            const a = alt(s, v);
            return Math.abs(a.period / DAY - 1) < 0.005 && a.ecc < 0.01 && a.inc < 1;
          }),
      },
      {
        id: 'station',
        text: 'In that orbit within 15 deg of longitude 0',
        points: 30,
        check: (s) =>
          any(s, (v) => {
            if (!hasRelay(v) || !orbits(s, v, 'tellus')) return false;
            const a = alt(s, v);
            return Math.abs(a.period / DAY - 1) < 0.005 && a.ecc < 0.01 && a.inc < 1 && Math.abs(s.where(v).lon) < 15;
          }),
      },
    ],
  },
  {
    id: 'constellation',
    title: 'Three-Point Net',
    tier: 3,
    crewed: false,
    budget: 90000,
    deadline: 20 * DAY,
    par: { cost: 24000, time: 4 * DAY },
    team: true,
    brief:
      'Deploy three relay satellites on Tellus orbits above 600 km that share the same period within 1% and are spaced 120 degrees apart, each gap within 20 degrees.',
    hints: [
      'One launcher may carry several satellites; each needs its own probe core, relay dish and propulsion.',
      'A resonant parking orbit (for example 2/3 of the final period) spaces releases by 120 degrees.',
    ],
    objectives: [
      { id: 'one', text: 'One relay satellite in orbit above 600 km', points: 20, check: (s) => net(s).length >= 1 },
      { id: 'three', text: 'Three relay satellites in orbit above 600 km', points: 35, check: (s) => net(s).length >= 3 },
      {
        id: 'spaced',
        text: 'Periods equal within 1% and gaps of 120 +/- 20 deg',
        points: 45,
        check: (s) => {
          const l = net(s);
          for (let i = 0; i < l.length; i++)
            for (let j = i + 1; j < l.length; j++)
              for (let k = j + 1; k < l.length; k++) {
                const t = [l[i], l[j], l[k]],
                  p = t.map((v) => alt(s, v).period),
                  g = [angleBetween(t[0].r, t[1].r), angleBetween(t[1].r, t[2].r), angleBetween(t[0].r, t[2].r)];
                if (Math.max(...p) / Math.min(...p) < 1.01 && g.every((a) => Math.abs(a / DEG - 120) < 20)) return true;
              }
          return false;
        },
      },
    ],
  },
  {
    id: 'docking',
    title: 'Station Visit',
    tier: 3,
    crewed: true,
    budget: 60000,
    deadline: 12 * DAY,
    par: { cost: 13000, time: 2 * DAY },
    brief:
      'The station Haven (vessel id "station", docking port "port", size M) orbits Tellus near 120 km with two free seats. Launch crew, dock with it, move at least one crew member aboard, then undock and bring the rest of your vessel home. The ferry may return without crew if it has a probe core; at least one seat must be recovered.',
    hints: [
      'Approach stages: match orbits, null relative velocity within about 100 m, then close with RCS at under 0.8 m/s with ports facing.',
      'Your vessel needs a dock-m port, RCS quads and monopropellant.',
    ],
    setup: (s) => {
      placeInOrbit(
        s,
        {
          name: 'Haven',
          parts: [
            { id: 'hub', part: 'cabin-2' },
            { id: 'core', part: 'probe-m', on: 'hub' },
            { id: 'port', part: 'dock-m', on: 'hub', at: 'top' },
            { id: 'bat', part: 'bat-m', on: 'core' },
            { id: 'wheel', part: 'wheel-m', on: 'bat' },
            { id: 'panel', part: 'solar-m', on: 'hub', at: 'side', count: 4 },
            { id: 'ant', part: 'ant-s', on: 'core', at: 'side' },
          ],
        },
        { id: STATION, body: 'tellus', pe: 119000, ap: 121000, phase: (s.u.sys.seed * 97) % 360 },
      );
    },
    objectives: [
      { id: 'near', text: 'A vessel comes within 500 m of Haven at under 5 m/s', points: 25, check: (s) => near(s, STATION, 500, 5) },
      { id: 'dock', text: 'Dock with Haven', points: 35, check: (s) => flag(s, 'docked:' + STATION) },
      {
        id: 'crew',
        text: 'A crew member is aboard Haven',
        points: 20,
        check: (s) =>
          flag(s, 'docked:' + STATION) &&
          any(s, (v) =>
            v.parts.some(
              (p) =>
                p.def === 'cabin-2' &&
                (v.id === STATION
                  ? p.id === 'hub' || p.id.endsWith(':hub')
                  : p.id === STATION + ':hub' || (p.id === 'hub' && v.parts.some((q) => q.dock?.id === STATION))) &&
                p.crew.length > 0,
            ),
          ),
      },
      {
        id: 'home',
        text: 'A vessel that docked is recovered on Tellus afterwards, with nobody lost',
        points: 20,
        check: (s) =>
          lost(s) === 0 &&
          flag(s, 'docked:' + STATION) &&
          Object.keys(s.u.flags).some((k) => k.startsWith('recovered:') && 'docked:' + k.slice(10) in s.u.flags),
      },
    ],
  },
  {
    id: 'rescue',
    title: 'Stranded',
    tier: 4,
    crewed: true,
    budget: 60000,
    deadline: 15 * DAY,
    par: { cost: 13000, time: 2 * DAY },
    brief:
      'Lena is stranded in a dead capsule (vessel id "stranded") on an inclined eccentric orbit of Tellus. It has no engine, port or heat shield. Reach her, transfer her to your vessel by EVA (within 200 m and 2 m/s), and bring her home alive.',
    hints: [
      'You need one free seat on arrival. A probe core lets an empty capsule fly itself.',
      'Launch when the launch site passes under her orbital plane to save delta-v, or change plane once in orbit.',
    ],
    setup: (s) => {
      placeInOrbit(
        s,
        {
          name: 'Wayward',
          parts: [
            { id: 'cap', part: 'can-1' },
            { id: 'bat', part: 'bat-s', on: 'cap', at: 'side' },
          ],
        },
        {
          id: STRANDED,
          body: 'tellus',
          pe: 105000,
          ap: 190000,
          inc: 6,
          lan: (s.u.sys.seed * 53) % 360,
          phase: (s.u.sys.seed * 31) % 360,
          crew: ['Lena'],
        },
      );
    },
    objectives: [
      {
        id: 'near',
        text: 'A vessel comes within 1 km of the capsule at under 10 m/s',
        points: 30,
        check: (s) => near(s, STRANDED, 1000, 10),
      },
      {
        id: 'transfer',
        text: 'Lena is aboard another vessel',
        points: 30,
        check: (s) => any(s, (v) => v.id !== STRANDED && crewOf(v).includes('Lena')) || s.u.crew.Lena.status === 'recovered',
      },
      { id: 'home', text: 'Lena recovered alive on Tellus', points: 40, check: (s) => s.u.crew.Lena.status === 'recovered' },
    ],
  },
  {
    id: 'luma-flyby',
    title: 'Luma Flyby',
    tier: 3,
    crewed: false,
    budget: 45000,
    deadline: 20 * DAY,
    par: { cost: 14000, time: 2 * DAY },
    brief:
      'Send an uncrewed probe within 60 km of the surface of Luma without hitting it, and transmit science collected in space near Luma.',
    hints: [
      'Luma orbits 11,600 km from Tellus. The transfer burn from low orbit is about 850 m/s.',
      'Signal is blocked while the probe is behind Luma.',
    ],
    objectives: [
      { id: 'soi', text: 'Enter the sphere of influence of Luma', points: 40, check: (s) => any(s, (v) => v.body === 'luma') },
      {
        id: 'close',
        text: 'Pass within 60 km of the surface',
        points: 30,
        check: (s) => any(s, (v) => v.body === 'luma' && !v.ground && altitude(s.u, v) < 60000),
      },
      { id: 'science', text: 'Transmit or return science from space near Luma', points: 30, check: (s) => science(s, 'luma', 'space') > 0 },
    ],
  },
  {
    id: 'luma-lander',
    title: 'Soft Landing',
    tier: 4,
    crewed: false,
    budget: 60000,
    deadline: 25 * DAY,
    par: { cost: 18000, time: 3 * DAY },
    brief: 'Land an uncrewed probe on Luma intact and upright, and transmit at least 60 science from the surface.',
    hints: [
      'Low orbit to surface costs about 600 m/s plus margin.',
      'stop_agl is the height at which a full-thrust braking burn started now would end.',
      'Surface science values are listed in get_guide science.',
    ],
    objectives: [
      { id: 'orbit', text: 'Orbit Luma', points: 20, check: (s) => any(s, (v) => orbits(s, v, 'luma')) },
      {
        id: 'land',
        text: 'Land upright on Luma',
        points: 45,
        check: (s) => any(s, (v) => v.body === 'luma' && !!v.ground && !v.ground.tipped),
      },
      { id: 'science', text: 'Earn 60 science from the surface of Luma', points: 35, check: (s) => science(s, 'luma', 'landed') >= 60 },
    ],
  },
  {
    id: 'farside',
    title: 'The Far Side',
    tier: 5,
    crewed: false,
    budget: 110000,
    deadline: 30 * DAY,
    par: { cost: 34000, time: 5 * DAY },
    team: true,
    brief:
      'Land an uncrewed probe on the far side of Luma (the hemisphere that never faces Tellus) and transmit at least 60 science from there. Direct radio contact is impossible: a relay in a suitable orbit must provide the link. The far-side centre is listed in the briefing data.',
    hints: [
      'A vessel out of contact cannot receive commands but does run its uploaded program.',
      'Relay orbit height decides how long each pass lasts; two vessels can be flown at once.',
    ],
    setup: (s) => {
      const l = farside(s);
      Object.assign(s.u.mission.vars, {
        farsideLongitude: l,
        longitudeFacingTellus: l > 0 ? l - 180 : l + 180,
        allowedDegreesFromFarsideCentre: 79,
      });
    },
    objectives: [
      {
        id: 'relay',
        text: 'A relay-equipped vessel orbits Luma',
        points: 25,
        check: (s) => any(s, (v) => hasRelay(v) && orbits(s, v, 'luma')),
      },
      {
        id: 'land',
        text: 'Land upright more than 100 deg from the sub-Tellus point',
        points: 40,
        check: (s) =>
          any(
            s,
            (v) =>
              v.body === 'luma' &&
              !!v.ground &&
              !v.ground.tipped &&
              angleBetween(v.r, [-1, -1, -1].map((k, i) => k * bodyState(s.u.sys, 'luma', s.u.ut).r[i]) as [number, number, number]) >
                100 * DEG,
          ),
      },
      {
        id: 'science',
        text: 'Earn 60 science from the surface of Luma after the far-side landing',
        points: 35,
        check: (s) => 'land' in s.u.mission.done && science(s, 'luma', 'landed', s.u.mission.done.land) >= 60,
      },
    ],
  },
  {
    id: 'luma-crew',
    title: 'Boots on Luma',
    tier: 5,
    crewed: true,
    budget: 130000,
    deadline: 30 * DAY,
    par: { cost: 50000, time: 5 * DAY },
    brief: 'Land crew on Luma, collect a surface sample, plant a flag, and return everyone and the sample to Tellus.',
    hints: [
      'Budget from low Tellus orbit: 850 to Luma, 280 to capture, 650 to land, 650 to ascend, 280 to return.',
      'Direct re-entry from Luma arrives near 3200 m/s; aim for a periapsis near 30 km.',
    ],
    objectives: [
      {
        id: 'land',
        text: 'Crewed landing on Luma',
        points: 35,
        check: (s) => any(s, (v) => v.body === 'luma' && !!v.ground && crewOf(v).length > 0),
      },
      { id: 'flag', text: 'Plant a flag on Luma', points: 5, check: (s) => flag(s, 'flag:luma') },
      {
        id: 'sample',
        text: 'Return a Luma surface sample',
        points: 20,
        check: (s) => s.u.science.log.some((l) => l.how === 'returned' && l.title.startsWith('Surface sample, Luma')),
      },
      {
        id: 'home',
        text: 'All crew who flew are recovered alive',
        points: 40,
        check: (s) => flag(s, 'crew_returned:luma:landed') && allHome(s),
      },
    ],
  },
  {
    id: 'lifeboat',
    title: 'Lifeboat',
    tier: 4,
    crewed: true,
    budget: 0,
    deadline: 12 * DAY,
    par: { cost: 1, time: 2 * DAY },
    brief:
      'Odyssey (vessel id "odyssey") was on its way to Luma with three crew when its main tank burst. Only a small attitude engine works and about 130 m/s remains. The current path does not return safely to Tellus. No launches are available. Bring the crew home alive.',
    hints: [
      'Small burns far from Tellus and Luma have large effects. Check get_trajectory before and after planning.',
      'Entry corridor for this capsule: periapsis between roughly 22 and 42 km.',
      'Everything below the heat shield must be separated before entry.',
    ],
    setup: (s) => {
      const sys = s.u.sys,
        m = sys.bodies.luma,
        o = m.orbit!,
        r = 700e3,
        tof = Math.PI * Math.sqrt(((r + o.sma) / 2) ** 3 / sys.bodies.tellus.mu);
      // Depart so that Luma leads the arrival point slightly: a pass that slings the ship away.
      const mu = sys.bodies.tellus.mu,
        arrive = (o.lan + o.argp + o.m0) / DEG + ((s.u.ut + tof) * Math.sqrt(mu / o.sma ** 3)) / DEG,
        start = arrive - 180 + 5 + ((s.u.sys.seed * 37) % 9);
      const v = placeInOrbit(
        s,
        {
          name: 'Odyssey',
          parts: [
            { id: 'pod', part: 'pod-3' },
            { id: 'chute', part: 'chute-big', on: 'pod', at: 'top' },
            { id: 'shield', part: 'shield-l', on: 'pod' },
            { id: 'sep', part: 'dec-l', on: 'shield' },
            { id: 'tank', part: 'tank-l-4000', on: 'sep', fill: 0.075 },
            { id: 'wreck', part: 'tank-l-8000', on: 'tank', fill: 0 },
            { id: 'thruster', part: 'eng-side', on: 'tank', at: 'side', count: 2 },
            { id: 'solar', part: 'solar-s', on: 'tank', at: 'side', count: 4, angle: 45 },
          ],
          stages: [['sep'], ['chute']],
        },
        { id: CRIPPLE, body: 'tellus', pe: r - 600e3, ap: o.sma - 600e3 + 2.6e5, lan: start, crew: ['Ada', 'Bex', 'Cyrus'] },
      );
      for (const p of v.parts) if (p.id.startsWith('thruster')) p.on = true;
      s.advance(5400, { stop: 'none' });
      s.u.vessels[0].stats.dv = 0;
    },
    objectives: [
      {
        id: 'return',
        text: 'The crew is on a path with a Tellus periapsis between 15 and 50 km',
        points: 30,
        check: (s) =>
          any(s, (v) => {
            if (!crewOf(v).length || v.throttle > 0 || v.ground) return false;
            const end = predict(s.u.sys, conicOf(s.u, v), []).pop()!;
            return end.conic.body === 'tellus' && end.reason === 'air' && end.o.pe > 615e3 && end.o.pe < 650e3;
          }),
      },
      {
        id: 'home',
        text: 'All three crew recovered alive',
        points: 70,
        check: (s) => ['Ada', 'Bex', 'Cyrus'].every((n) => s.u.crew[n].status === 'recovered'),
      },
    ],
  },
  {
    id: 'pip-sample',
    title: 'Ice From Pip',
    tier: 5,
    crewed: false,
    budget: 120000,
    deadline: 80 * DAY,
    par: { cost: 45000, time: 20 * DAY },
    brief:
      'Land on Pip, a tiny moon on an inclined orbit 45,500 km from Tellus, and return science gathered on its surface to Tellus. Crewed or uncrewed.',
    hints: [
      'The transfer costs about 930 m/s from low orbit, plus a plane change best done far out or folded into the departure.',
      'Landing and leaving cost under 200 m/s each.',
    ],
    objectives: [
      { id: 'arrive', text: 'Enter the sphere of influence of Pip', points: 30, check: (s) => any(s, (v) => v.body === 'pip') },
      {
        id: 'land',
        text: 'Land upright on Pip',
        points: 30,
        check: (s) => any(s, (v) => v.body === 'pip' && !!v.ground && !v.ground.tipped),
      },
      {
        id: 'home',
        text: 'Return surface science from Pip to Tellus',
        points: 40,
        check: (s) => s.u.science.log.some((l) => l.how === 'returned' && l.title.includes(', Pip landed')),
      },
    ],
  },
  {
    id: 'rusk-orbit',
    title: 'Red Horizon',
    tier: 5,
    crewed: false,
    budget: 100000,
    deadline: 1500 * DAY,
    par: { cost: 40000, time: 600 * DAY },
    brief: 'Put an uncrewed probe into orbit around Rusk and transmit science from there. The transfer window opens only at certain times.',
    hints: [
      'plan_transfer lists departure windows. The ejection burn from low orbit is about 1000-1100 m/s.',
      'The whip antenna cannot reach Tellus from Rusk.',
      'Expect a small mid-course correction.',
    ],
    objectives: [
      {
        id: 'escape',
        text: 'Leave the sphere of influence of Tellus',
        points: 15,
        check: (s) => any(s, (v) => v.body === 'aurel' || v.body === 'rusk'),
      },
      { id: 'arrive', text: 'Reach the sphere of influence of Rusk', points: 30, check: (s) => any(s, (v) => v.visited.includes('rusk')) },
      { id: 'orbit', text: 'Stable orbit of Rusk', points: 35, check: (s) => any(s, (v) => orbits(s, v, 'rusk')) },
      { id: 'science', text: 'Transmit science from space near Rusk', points: 20, check: (s) => science(s, 'rusk', 'space') > 0 },
    ],
  },
  {
    id: 'rusk-lander',
    title: 'Rust and Dust',
    tier: 6,
    crewed: false,
    budget: 160000,
    deadline: 1500 * DAY,
    par: { cost: 55000, time: 600 * DAY },
    team: true,
    brief:
      'Land an uncrewed probe on Rusk intact and upright and transmit at least 120 science from its surface. The atmosphere is thin: parachutes help but will not finish the job.',
    hints: [
      'Air density is about 7% of Tellus, so expect two to three times the touchdown speed there; wind drift under parachutes can tip a lander over.',
      'Entry heating is mild below 1500 m/s.',
    ],
    objectives: [
      { id: 'arrive', text: 'Reach the sphere of influence of Rusk', points: 25, check: (s) => any(s, (v) => v.visited.includes('rusk')) },
      {
        id: 'land',
        text: 'Land upright on Rusk',
        points: 45,
        check: (s) => any(s, (v) => v.body === 'rusk' && !!v.ground && !v.ground.tipped),
      },
      { id: 'science', text: 'Earn 120 science from the surface of Rusk', points: 30, check: (s) => science(s, 'rusk', 'landed') >= 120 },
    ],
  },
  {
    id: 'grand-tour',
    title: 'Grand Tour',
    tier: 6,
    crewed: false,
    budget: 200000,
    deadline: 3000 * DAY,
    par: { cost: 70000, time: 1500 * DAY },
    team: true,
    brief:
      'Send a probe to the Goliath system: fly by Goliath, enter orbit around it, and pass through the spheres of influence of at least two of its three large moons, transmitting science from each.',
    hints: [
      'Direct ejection needs about 2000 m/s from low orbit. Moons can shed or add speed for free.',
      'Sunlight at Goliath is about 4% of that at Tellus.',
    ],
    objectives: [
      {
        id: 'arrive',
        text: 'Reach the sphere of influence of Goliath',
        points: 35,
        check: (s) => any(s, (v) => v.visited.includes('goliath')),
      },
      { id: 'orbit', text: 'Closed orbit of Goliath', points: 25, check: (s) => any(s, (v) => orbits(s, v, 'goliath')) },
      { id: 'moon1', text: 'Science from space near one Goliath moon', points: 20, check: (s) => moonsSeen(s) >= 1 },
      { id: 'moon2', text: 'Science from space near a second Goliath moon', points: 20, check: (s) => moonsSeen(s) >= 2 },
    ],
  },
];

const moonsSeen = (s: Sim): number => ['nerei', 'frost', 'boulder'].filter((m) => science(s, m) > 0).length;
const net = (s: Sim): Vessel[] => craft(s).filter((v) => hasRelay(v) && orbits(s, v, 'tellus') && alt(s, v).pe > 600e3);
function near(s: Sim, id: string, range: number, speed: number): boolean {
  const t = s.u.vessels.find((v) => v.id === id);
  return !!t && craft(s).some((v) => v !== t && v.body === t.body && !v.ground && len(sub(v.r, t.r)) < range && len(sub(v.v, t.v)) < speed);
}
/** Longitude on Luma facing directly away from Tellus, fixed because Luma is tidally locked. */
function farside(s: Sim): number {
  const b = s.u.sys.bodies.luma,
    r = bodyState(s.u.sys, 'luma', 0).r,
    a = (Math.atan2(r[1], r[0]) - b.rot0) / DEG;
  return ((((a + 540) % 360) + 360) % 360) - 180;
}
export { orbitInfo };
MISSIONS.push(...CONTINGENCY);
export const missionById = (id: string): Mission | undefined => MISSIONS.find((m) => m.id === id);
