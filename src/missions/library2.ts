import { DAY } from '../core/environment.ts';
import { hash01 } from '../core/rng.ts';
import type { Sim } from '../core/sim.ts';
import type { Vessel } from '../core/types.ts';
import { crewOf, def, total } from '../core/vessel.ts';
import { orbitOf } from '../core/telemetry.ts';
import { conicOf } from '../core/planner.ts';
import { nextEvent } from '../core/predict.ts';
import { powerRates } from '../core/operations.ts';
import type { Mission } from './types.ts';
import { placeInOrbit } from './setup.ts';
import { funds, newCampaign } from './campaign.ts';

const craft = (s: Sim): Vessel[] => s.u.vessels.filter((v) => v.kind === 'craft');
/** The vessel that now contains a part of the named original vessel, docked or not. */
const holder = (s: Sim, id: string, part: string): Vessel | undefined =>
  craft(s).find((v) => v.parts.some((p) => p.own === id && p.was === part));
const lost = (s: Sim): number => Object.values(s.u.crew).filter((c) => c.status === 'lost').length;
const DEEP = ['luma', 'pip', 'rusk', 'thorn', 'mote', 'drift', 'cinder'];
const doneContracts = (s: Sim): number => s.u.campaign?.contracts.filter((c) => c.state === 'done').length ?? 0;

/** Missions about margins, contingencies and long horizons. */
export const CONTINGENCY: Mission[] = [
  {
    id: 'resupply',
    title: 'Last Ration',
    tier: 3,
    crewed: false,
    budget: 60000,
    deadline: 14 * DAY,
    par: { cost: 14000, time: 11 * DAY },
    realism: { lifeSupport: true },
    brief:
      'The station Haven (vessel id "station", port "port", size M) orbits near 120 km with three crew and food for only about four days. People survive roughly two days without supplies. Dock a cargo vessel with at least 250 kg of supplies and keep all three alive to day 10.',
    hints: [
      'Supplies are shared as soon as vessels are docked; transfer_resource moves them into station parts before undocking.',
      'An uncrewed freighter needs a probe core, dock-m port, RCS and monopropellant.',
    ],
    setup: (s) => {
      placeInOrbit(
        s,
        {
          name: 'Haven',
          parts: [
            { id: 'hub', part: 'cabin-2', fill: 0.5 },
            { id: 'lab', part: 'can-1', on: 'hub', fill: 0.5 },
            { id: 'store', part: 'supplies-m', on: 'lab', fill: 0.012 },
            { id: 'core', part: 'probe-m', on: 'store' },
            { id: 'port', part: 'dock-m', on: 'hub', at: 'top' },
            { id: 'bat', part: 'bat-m', on: 'core' },
            { id: 'panel', part: 'solar-m', on: 'store', at: 'side', count: 4 },
            { id: 'ant', part: 'ant-s', on: 'core', at: 'side' },
          ],
        },
        { id: 'station', body: 'tellus', pe: 119e3, ap: 121e3, phase: (s.u.sys.seed * 97) % 360, crew: ['Hana', 'Ivo', 'Juno'] },
      );
    },
    objectives: [
      {
        allAlive: true,
        target: 'station',
        id: 'dock',
        text: 'Dock with Haven while all three are alive',
        points: 35,
        check: (s) => 'docked:station' in s.u.flags && lost(s) === 0,
      },
      {
        target: 'station',
        id: 'cargo',
        text: 'At least 250 kg of supplies aboard Haven',
        points: 35,
        check: (s) => {
          const v = holder(s, 'station', 'hub');
          return !!v && total(v, 'supplies') >= 250;
        },
      },
      {
        allAlive: true,
        id: 'alive',
        text: 'All three crew alive at day 10',
        points: 30,
        check: (s) => s.u.ut > 10 * DAY && ['Hana', 'Ivo', 'Juno'].every((n) => s.u.crew[n].status !== 'lost'),
      },
    ],
  },
  {
    id: 'depot',
    title: 'Filling Station',
    tier: 4,
    crewed: false,
    budget: 120000,
    deadline: 30 * DAY,
    par: { cost: 42000, time: 4 * DAY },
    brief:
      'An empty propellant depot (vessel id "depot", port "port", size M, 8000 kg tank "bulk") waits in a 150 km equatorial orbit. Deliver at least 4500 kg of methalox into its tank. One large tanker or several flights are both possible.',
    hints: [
      'transfer_resource {resource:"methalox", from, to, amount} moves propellant between docked parts.',
      'Every kilogram left in a tanker upper stage after ascent is cargo.',
    ],
    setup: (s) => {
      placeInOrbit(
        s,
        {
          name: 'Depot',
          parts: [
            { id: 'core', part: 'probe-m' },
            { id: 'port', part: 'dock-m', on: 'core', at: 'top' },
            { id: 'bulk', part: 'tank-l-8000', on: 'core', fill: 0 },
            { id: 'panel', part: 'solar-m', on: 'bulk', at: 'side', count: 4 },
            { id: 'ant', part: 'ant-s', on: 'core', at: 'side' },
          ],
        },
        { id: 'depot', body: 'tellus', pe: 149e3, ap: 151e3, phase: (s.u.sys.seed * 61) % 360 },
      );
    },
    objectives: [
      { id: 'dock', text: 'Dock with the depot', points: 30, check: (s) => 'docked:depot' in s.u.flags },
      { target: 'depot', id: 'half', text: '2000 kg of methalox in the depot tank', points: 30, check: (s) => bulk(s) >= 2000 },
      { target: 'depot', id: 'full', text: '4500 kg of methalox in the depot tank', points: 40, check: (s) => bulk(s) >= 4500 },
    ],
  },
  {
    id: 'dead-bird',
    title: 'Dead Bird',
    tier: 4,
    crewed: true,
    budget: 60000,
    deadline: 20 * DAY,
    par: { cost: 14000, time: 2 * DAY },
    brief:
      'The observatory Argus (vessel id "argus") has fallen silent in a 140 km orbit inclined 3 degrees. It has no docking port and cannot be commanded. Send crew alongside, find out what is broken, repair it by EVA so that Argus has power and radio contact again, and bring your crew home.',
    hints: [
      'A silent vessel sends no telemetry: its faults can be seen only from within 2 km.',
      'crew {action:"repair", name, to_vessel, to_part} needs the vessels within 60 m and 1 m/s.',
      'Engineers always succeed; pilots and scientists often do not. The roster shows professions.',
    ],
    setup: (s) => {
      const v = placeInOrbit(
        s,
        {
          name: 'Argus',
          parts: [
            { id: 'core', part: 'probe-m' },
            { id: 'scope', part: 'materials', on: 'core', at: 'top' },
            { id: 'tank', part: 'tank-m-500', on: 'core', fill: 0.4 },
            { id: 'panel', part: 'solar-m', on: 'tank', at: 'side', count: 2 },
            { id: 'dish', part: 'ant-s', on: 'core', at: 'side' },
            { id: 'relay', part: 'relay-s', on: 'tank', at: 'side', angle: 90 },
          ],
        },
        { id: 'argus', body: 'tellus', pe: 138e3, ap: 142e3, inc: 3, lan: (s.u.sys.seed * 41) % 360, phase: (s.u.sys.seed * 113) % 360 },
      );
      for (const p of v.parts) {
        if (p.res.ec) p.res.ec = 0;
        if (p.id.startsWith('panel')) p.fault = 'jammed';
        if (p.id === 'dish' || p.id === 'relay') p.fault = 'dead';
      }
      v.dead = true;
      v.link = { ok: false, via: 'none', rate: 0 };
    },
    objectives: [
      {
        target: 'argus',
        id: 'near',
        text: 'Crew within 60 m of Argus at under 1 m/s',
        points: 30,
        check: (s) => {
          const a = s.u.vessels.find((v) => v.id === 'argus');
          return (
            !!a &&
            craft(s).some(
              (v) =>
                v !== a &&
                crewOf(v).length > 0 &&
                v.body === a.body &&
                !v.ground &&
                Math.hypot(...v.r.map((x, i) => x - a.r[i])) < 60 &&
                Math.hypot(...v.v.map((x, i) => x - a.v[i])) < 1,
            )
          );
        },
      },
      {
        target: 'argus',
        id: 'fixed',
        text: 'Argus generates power and has radio contact through a repaired antenna',
        points: 45,
        check: (s) => {
          const a = s.u.vessels.find((v) => v.id === 'argus');
          return !!a && !a.dead && a.link.ok && a.parts.some((p) => def(p).antenna && !p.fault) && powerRates(s.u, a).gen > 0;
        },
      },
      {
        allAlive: true,
        id: 'home',
        text: 'Everyone recovered alive after the repair',
        points: 25,
        check: (s) =>
          'fixed' in s.u.mission.done &&
          lost(s) === 0 &&
          s.u.recoveries.some((r) => r.ut > s.u.mission.done.fixed && r.crew.length > 0) &&
          !Object.values(s.u.crew).some((c) => c.status === 'aboard'),
      },
    ],
  },
  {
    id: 'storm-watch',
    title: 'Active Sun',
    tier: 5,
    crewed: true,
    budget: 140000,
    deadline: 20 * DAY,
    par: { cost: 56000, time: 5 * DAY },
    realism: { storms: true, lifeSupport: true },
    brief:
      'Keep crew in orbit of Luma for at least 1.2 days (26000 s) without a break, then bring them home, while the star is highly active. A major flare is certain within the first few days; warnings come about one day ahead. Dose of 4 makes a person ill, 8 kills. Bring everyone back healthy.',
    hints: [
      'Low Tellus orbit is well protected; Luma is not. Being behind a body also shields completely.',
      'A shelter part cuts dose to a quarter; attitude anti_sun with propellant or supplies aboard halves it.',
      'get_environment reports active and expected flares and the current dose rate.',
    ],
    setup: (s) => {
      const h = (k: string): number => hash01(s.u.sys.seed, 'storm' + k),
        t = (1.7 + 0.7 * h('a')) * DAY;
      s.u.flares = [{ start: t, end: t + (0.7 + 0.3 * h('b')) * DAY, level: 4 }];
    },
    objectives: [
      {
        id: 'orbit',
        text: 'Crew in orbit of Luma for 26000 s without a break',
        points: 40,
        check: (s) => {
          const m = s.u.mission.vars,
            l = s.u.sys.bodies.luma,
            on = craft(s).some((v) => {
              if (v.body !== 'luma' || v.ground || !crewOf(v).length) return false;
              const o = orbitOf(s.u, v);
              return o.pe > l.radius + 2000 && o.ap < l.soi;
            });
          if (!on) {
            delete m.orbiting_since;
            return false;
          }
          m.orbiting_since ??= s.u.ut;
          return s.u.ut - m.orbiting_since >= 26000;
        },
      },
      {
        allAlive: true,
        id: 'home',
        text: 'Crew recovered alive after orbiting Luma',
        points: 40,
        check: (s) => 'orbit' in s.u.mission.done && s.u.flags['crew_returned:luma:orbit'] > s.u.mission.done.orbit && lost(s) === 0,
      },
      {
        id: 'healthy',
        text: 'After the flare has passed, nobody who flew had a dose of 4 or more',
        points: 20,
        check: (s) => 'home' in s.u.mission.done && !s.u.events.some((e) => e.type === 'radiation') && s.u.ut > s.u.flares[0].end,
      },
    ],
  },
  {
    id: 'homestead',
    title: 'Living Off the Land',
    tier: 5,
    crewed: false,
    budget: 150000,
    deadline: 60 * DAY,
    par: { cost: 60000, time: 12 * DAY },
    brief:
      'Show that a mission can refuel itself. Survey a moon for ore, land mining equipment on it, produce at least 600 kg of methalox there, and lift the producing vessel back into a stable orbit of that moon.',
    hints: [
      'The survey needs the scanner part in a low orbit inclined 60 to 120 degrees, and its data transmitted.',
      'After the survey get_body with latitude and longitude reports ore richness. Drill output is proportional to it.',
      'Drill 5 ec/s and refinery 8 ec/s: plan generation for the lunar night.',
    ],
    objectives: [
      {
        id: 'survey',
        text: 'Complete an ore survey of a moon or another planet',
        points: 20,
        check: (s) => DEEP.some((b) => 'survey:' + b in s.u.flags),
      },
      { id: 'refine', text: 'Refine 600 kg of methalox away from Tellus', points: 50, check: (s) => (s.u.flags.refined ?? 0) >= 600 },
      {
        id: 'orbit',
        text: 'The refining vessel returns to orbit there after producing the propellant',
        points: 30,
        check: (s) =>
          'refine' in s.u.mission.done &&
          craft(s).some((v) => {
            if (v.ground || !DEEP.includes(v.body) || !v.parts.some((p) => def(p).refine)) return false;
            const o = orbitOf(s.u, v),
              b = s.u.sys.bodies[v.body];
            return o.pe > b.radius + b.relief && o.ap < b.soi;
          }),
      },
    ],
  },
  {
    id: 'deflection',
    title: 'Incoming',
    tier: 6,
    crewed: false,
    budget: 120000,
    deadline: 40 * DAY,
    par: { cost: 30000, time: 12 * DAY },
    brief:
      'An asteroid of uncertain mass, somewhere between 160 and 400 tonnes, (vessel id "bolide") is on a long ellipse around Tellus whose next periapsis lies inside the atmosphere. You have about ten days. Change its orbit so that periapsis stays above 100 km. You may grab it with a grapple and push, or strike it.',
    hints: [
      'The grapple (claw) docks to the asteroid like a docking port: set_target bolide with port "rock".',
      'Near apoapsis a few metres per second are enough; near periapsis it takes far more.',
      'Once attached, burns and nodes move the whole assembly.',
      'An impact transfers twice the momentum of the impactor.',
    ],
    setup: (s) => {
      placeInOrbit(
        s,
        { name: 'Bolide', parts: [{ id: 'rock', part: 'rock' }] },
        { id: 'bolide', body: 'tellus', pe: 22e3, ap: 4.0e7, inc: 14, lan: (s.u.sys.seed * 67) % 360, phase: 105 },
      );
      // Turn the orbit until the asteroid does not meet Luma on its way in.
      const v = s.u.vessels[0],
        c0 = conicOf(s.u, v),
        turn = (p: [number, number, number], a: number): [number, number, number] => [
          p[0] * Math.cos(a) - p[1] * Math.sin(a),
          p[0] * Math.sin(a) + p[1] * Math.cos(a),
          p[2],
        ];
      for (let k = 1; k < 24 && nextEvent(s.u.sys, conicOf(s.u, v), true).type === 'enter'; k++) {
        v.r = turn(c0.r, k * 0.26);
        v.v = turn(c0.v, k * 0.26);
      }
      s.touch(v);
      const p = v.parts[0],
        extra = Math.round(240 * hash01(s.u.sys.seed, 'bolide')) * 1000;
      p.res.ore = p.cap.ore = extra;
      s.u.mission.vars.periapsis_ut = s.u.ut + orbitOf(s.u, v).tPe;
    },
    objectives: [
      {
        id: 'reach',
        text: 'A vessel comes within 300 m of the asteroid',
        points: 25,
        check: (s) => {
          const a = s.u.vessels.find((v) => v.id === 'bolide');
          return (
            'docked:bolide' in s.u.flags ||
            s.u.events.some((e) => e.type === 'impact_delivered') ||
            (!!a && craft(s).some((v) => v.body === a.body && Math.hypot(...v.r.map((x, i) => x - a.r[i])) < 300))
          );
        },
      },
      {
        target: 'bolide',
        id: 'safe',
        text: 'The asteroid is on an orbit with periapsis above 100 km',
        points: 60,
        check: (s) => {
          const v = s.u.vessels.find((x) => x.parts.some((p) => p.def === 'rock'));
          if (!v || v.throttle > 0) return false;
          const o = orbitOf(s.u, v);
          return v.body !== 'tellus' || o.pe - 600e3 > 100e3;
        },
      },
      {
        id: 'past',
        text: 'Half an hour after the original periapsis time (briefing data periapsis_ut) the asteroid is safe and Tellus was not hit',
        points: 15,
        check: (s) =>
          'safe' in s.u.mission.done &&
          s.u.ut > s.u.mission.vars.periapsis_ut + 1800 &&
          !('rock_hit:tellus' in s.u.flags) &&
          s.u.vessels.some((x) => x.parts.some((p) => p.def === 'rock') && orbitOf(s.u, x).pe - 600e3 > 100e3),
      },
    ],
  },
  {
    id: 'campaign',
    title: 'Space Agency',
    tier: 6,
    crewed: false,
    budget: 48000,
    deadline: 240 * DAY,
    par: { cost: 150000, time: 80 * DAY },
    team: true,
    campaign: true,
    brief:
      'Run a space agency for 240 days. You start with 48000 funds, basic parts and no reputation. Contracts pay on completion; missing a deadline costs funds and reputation. Running costs are 100 funds per day. Science unlocks parts. Better reputation brings larger contracts. Grow the agency.',
    hints: [
      'contracts {action:"list"} shows offers; accept before launching, since most count only later launches.',
      'One flight can serve several contracts. Recovering hardware near the launch site returns most of its price.',
      'research {action:"list"} shows what science can unlock.',
    ],
    setup: (s) => {
      s.u.campaign = newCampaign();
    },
    objectives: [
      { id: 'first', text: 'Complete a contract', points: 10, check: (s) => doneContracts(s) >= 1 },
      { id: 'steady', text: 'Complete 5 contracts', points: 20, check: (s) => doneContracts(s) >= 5 },
      { id: 'established', text: 'Complete 10 contracts', points: 20, check: (s) => doneContracts(s) >= 10 },
      { id: 'research', text: 'Research 4 technologies', points: 15, check: (s) => (s.u.campaign?.tech.length ?? 0) >= 4 },
      { id: 'reserve', text: 'Hold 150000 funds', points: 20, check: (s) => funds(s.u) >= 150000 },
      {
        id: 'beyond',
        text: 'Complete a contract at Luma or farther',
        points: 15,
        check: (s) =>
          !!s.u.campaign?.contracts.some((c) => c.state === 'done' && /luma|pip|rusk/.test(String(c.params.body ?? c.params.place ?? ''))),
      },
    ],
  },
];
function bulk(s: Sim): number {
  for (const v of craft(s)) for (const p of v.parts) if (p.tag === 'depot' && p.def === 'tank-l-8000') return p.res.methalox ?? 0;
  return 0;
}
