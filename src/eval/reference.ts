import { type Report } from '../missions/score.ts';
import type { Assist } from '../missions/types.ts';
import { type RealismName, Session } from '../server/session.ts';
import type { Design } from '../core/design.ts';

/** Scripted pilot limited to the public tools. */
class Pilot {
  s: Session;
  v = '';
  constructor(s: Session) {
    this.s = s;
  }
  do(tool: string, args: Record<string, unknown> = {}): any {
    let r = this.s.call(tool, args);
    if (!r.ok && r.text.startsWith('NO SIGNAL')) {
      this.until('link == 1', 1e6);
      r = this.s.call(tool, args);
    }
    if (!r.ok) throw new Error(`${tool}: ${r.text}`);
    return r.data;
  }
  /** Same, for the current vessel. */
  my(tool: string, args: Record<string, unknown> = {}): any {
    return this.do(tool, { vessel: this.v, ...args });
  }
  launch(design: string | Design, crew?: number | string[]): void {
    this.v = this.do('launch', { design, ...(crew === undefined ? {} : { crew }) }).vessel;
  }
  /** Advances until the condition, passing over intermediate events. */
  until(cond: string, max = 86400): any {
    let left = max,
      r: any;
    for (let i = 0; i < 60 && left > 1; i++) {
      r = this.my('advance', { until: cond, seconds: left });
      if (/condition/.test(r.reason)) return r;
      if ((/crew_lost|failed/.test(r.reason) && !/contract/.test(r.reason)) || typeof r.vessel === 'string')
        throw new Error(`while waiting for ${cond}: ${r.reason} ${r.events.slice(-3).join(' | ')}`);
      left -= r.elapsed;
    }
    throw new Error(`condition never met: ${cond} (${r?.reason})`);
  }
  /** Runs an armed autopilot, node or program to its end. */
  finish(max = 3e7): any {
    let left = max;
    for (let i = 0; i < 80 && left > 1; i++) {
      const r = this.my('advance', { seconds: left });
      const log = r.events.join('\n');
      if (/\] (autopilot_done|program_done|landed|splashdown):/.test(log)) return r;
      const gone = typeof r.vessel === 'string';
      if (gone || /\] (crew_lost|autopilot_failed|power_out|node_missed|mission_failed):/.test(log))
        throw new Error(`${r.reason}: ${r.events.slice(-2).join(' | ')}`);
      if (/elapsed/.test(r.reason)) break;
      left -= r.elapsed;
    }
    throw new Error('operation did not finish');
  }
  /** Coasts to the next sphere-of-influence change. */
  soi(max = 6e7): void {
    for (let i = 0; i < 40; i++) {
      const r = this.my('advance', { seconds: max });
      if (r.events.some((e: string) => /\] soi_change:/.test(e))) return;
      if (/elapsed|lost|failed|missed/.test(r.reason) && !/contract/.test(r.reason)) throw new Error(`no SOI change: ${r.reason}`);
    }
  }
  /** Coasts to a body, passing through others on the way. */
  arrive(body: string): void {
    for (let i = 0; i < 8; i++) {
      this.soi();
      if (this.my('get_status').body === body) return;
    }
    throw new Error(`never reached ${body}`);
  }
  docked(seconds: number): void {
    const r = this.my('advance', { seconds });
    if (!/docked/.test(r.reason)) throw new Error(`docking: ${r.reason} ${r.events.join(' | ')}`);
    if (!this.s.sim.u.vessels.some((v) => v.id === this.v))
      this.v = this.s.sim.u.vessels.find((v) => v.parts.some((x) => x.id.startsWith(this.v + ':') || x.dock?.id === this.v))!.id;
  }
  has(part: string): boolean {
    return this.my('get_parts').parts.some((x: string) => x.startsWith(part + ':'));
  }
  fuel(part: string): number {
    return this.s.sim.u.vessels.find((v) => v.id === this.v)!.parts.find((x) => x.id === part)?.res.methalox ?? 0;
  }
  report(): void {
    this.until('link == 1 && charge > 0.4', 1e6);
    this.my('science', { action: 'run' });
    this.until('link == 1', 1e6);
    this.my('science', { action: 'transmit' });
  }
  ascend(altitude = 90000): void {
    this.my('autopilot', { mode: 'ascent', altitude });
    this.finish();
  }
  burn(): any {
    this.my('execute_node');
    return this.finish();
  }
  node(tool: string, args: Record<string, unknown>): any {
    const r = this.my(tool, args);
    this.burn();
    return r;
  }
  /** Trims arrival at a body with a small burn after `wait` seconds. */
  trim(body: string, periapsis: number, wait: number, extra: Record<string, unknown> = {}): void {
    const r = this.my('optimize_node', { body, periapsis, start_ut: this.s.sim.u.ut + wait, ...extra });
    if (r.dv > 0.15) this.burn();
    else this.my('remove_nodes');
  }
  /** Re-entry of a capsule: drops service modules, points the shield, waits for touchdown and recovers. */
  home(): void {
    this.until('altitude < 110000', 3e6);
    this.my('set_controls', { attitude: 'surface_retrograde' });
    this.until('pointing_error < 2', 300);
    for (;;) {
      const st = this.my('get_parts');
      if (!st.stages.length || !st.stages.some((x: string[]) => x.some((id) => /^sep/.test(id)))) break;
      this.my('stage');
    }
    this.my('set_controls', { attitude: 'surface_retrograde' });
    this.my('part_action', { action: 'chutes' });
    this.until('landed == 1', 20000);
    this.my('recover_vessel');
  }
}

const ASCENT = (apo: number): Record<string, unknown> => ({
  autostage: true,
  phases: [
    { name: 'liftoff', do: ['stage'], throttle: 1, pitch: 90, heading: 90, until: 'surface_speed > 70' },
    {
      name: 'turn',
      pitch: 'interp(altitude, 1000,85, 12000,60, 30000,30, 50000,5)',
      heading: 90,
      throttle: 'clamp(2.2/max(twr,0.1),0.2,1)',
      until: `apoapsis > ${apo}`,
    },
    { name: 'coast', throttle: 0, attitude: 'prograde', until: 'altitude > 70500 && eta_apoapsis < 25' },
    { name: 'circularise', pitch: 'clamp(-vertical_speed*0.2,-15,25)', heading: 90, throttle: 1, until: `periapsis > ${apo - 6000}` },
    { name: 'done', throttle: 0, attitude: 'prograde', until: 'phase_time > 1' },
  ],
});

const toRusk = (p: Pilot, periapsis: number): void => {
  p.ascend(90000);
  p.my('part_action', { action: 'antennas' });
  p.node('plan_transfer', { target: 'rusk', periapsis });
  p.arrive('aurel');
  p.trim('rusk', periapsis, 400000);
  p.arrive('rusk');
  p.trim('rusk', periapsis, 600);
};
const toLuma = (p: Pilot, periapsis: number): void => {
  p.node('plan_transfer', { target: 'luma', periapsis });
  p.trim('luma', periapsis, 3600);
  p.arrive('luma');
  p.node('plan_maneuver', { kind: 'circularize', at: 'periapsis' });
  p.until('link == 1', 1e5);
};

/** Two-stage launcher with solid boosters used under several payloads. */
const BASE: Design['parts'] = [
  { id: 'sep1', part: 'dec-m', on: 'eng2' },
  { id: 'tank1', part: 'tank-m-4000', on: 'sep1' },
  { id: 'tank1b', part: 'tank-m-4000', on: 'tank1' },
  { id: 'eng1', part: 'eng-swivel', on: 'tank1b' },
  { id: 'fin', part: 'fin-l', on: 'eng1', at: 'side', count: 4 },
  { id: 'sideDec', part: 'dec-side', on: 'tank1b', at: 'side', count: 2, angle: 45, offset: 0.6 },
  { id: 'srb', part: 'srb-l', on: 'sideDec' },
  { id: 'cone', part: 'nose-m', on: 'srb', at: 'top' },
];
/** Uncrewed docking freighter carrying the given parts between probe core and upper stage. */
const freighter = (name: string, cargo: Design['parts'], last: string): Design => ({
  name,
  parts: [
    { id: 'brain', part: 'probe-m' },
    { id: 'port', part: 'dock-m', on: 'brain', at: 'top' },
    ...cargo,
    { id: 'mono', part: 'mono-m', on: last, fill: 0.4 },
    { id: 'tank2', part: 'tank-m-4000', on: 'mono' },
    { id: 'eng2', part: 'eng-loft', on: 'tank2' },
    { id: 'rcs', part: 'rcs-quad', on: 'tank2', at: 'side', count: 4, angle: 45, offset: 1 },
    { id: 'solar', part: 'solar-s', on: 'tank2', at: 'side', count: 4 },
    { id: 'ant', part: 'ant-s', on: 'brain', at: 'side' },
    ...BASE,
  ],
  stages: [['eng1', 'srb'], ['sideDec'], ['sep1', 'eng2']],
});
const dockWith = (p: Pilot, id: string): void => {
  p.my('set_target', { target: id, port: 'port' });
  p.my('autopilot', { mode: 'rendezvous' });
  p.finish();
  p.my('autopilot', { mode: 'dock' });
  p.docked(5000);
};

/** Runs the campaign on small satellites, short passenger hops and home science, then moves outward. */
function agency(p: Pilot): void {
  const u = (): Pilot['s']['sim']['u'] => p.s.sim.u,
    offers = (): any[] => p.do('contracts', { action: 'list' }).offers,
    take = (id: number): void => {
      p.do('contracts', { action: 'accept', id });
    },
    wait = (days: number): void => {
      p.do('advance', { seconds: days * 21549, stop_on: 'none' });
    };
  const goal = (id: string): boolean => p.s.report().objectives.find((o) => o.id === id)!.done;
  const probe = (big: boolean): Design => ({
    name: 'Scout',
    parts: [
      { id: 'core', part: 'probe-s' },
      { id: 'tip', part: 'nose-s', on: 'core', at: 'top' },
      { id: 'thermo', part: 'thermometer', on: 'core', at: 'side' },
      { id: 'baro', part: 'barometer', on: 'core', at: 'side', angle: 180 },
      { id: 'ant', part: 'ant-s', on: 'core', at: 'side', angle: 90 },
      { id: 'bat', part: 'bat-s', on: 'core', at: 'side', angle: 270 },
      { id: 'wide', part: 'adapter-sm', on: 'core' },
      { id: 'tank2', part: 'tank-m-2000', on: 'wide' },
      ...(big ? [{ id: 'tank3', part: 'tank-m-2000', on: 'tank2' }] : []),
      { id: 'solar', part: 'solar-s', on: 'tank2', at: 'side', count: 4 },
      { id: 'eng2', part: 'eng-loft', on: big ? 'tank3' : 'tank2' },
      { id: 'sep1', part: 'dec-m', on: 'eng2' },
      ...[1, 2, 3, 4].map((i) => ({ id: 't' + i, part: 'tank-m-2000', on: i === 1 ? 'sep1' : 't' + (i - 1) })),
      { id: 'eng1', part: 'eng-swivel', on: 't4' },
      { id: 'fin', part: 'fin-l', on: 'eng1', at: 'side', count: 4 },
      { id: 'sideDec', part: 'dec-side', on: 't4', at: 'side', count: 2, angle: 45 },
      { id: 'srb', part: 'srb-m', on: 'sideDec' },
      { id: 'cone', part: 'nose-m', on: 'srb', at: 'top' },
    ],
    stages: [['eng1', 'srb'], ['sideDec'], ['sep1', 'eng2']],
  });
  const lab: Design = {
    name: 'Lab Hop',
    parts: [
      { id: 'pod', part: 'pod-1' },
      { id: 'chute', part: 'chute-nose', on: 'pod', at: 'top' },
      { id: 'goo', part: 'goo', on: 'pod', at: 'side', count: 2 },
      { id: 'thermo', part: 'thermometer', on: 'pod', at: 'side', angle: 90 },
      { id: 'baro', part: 'barometer', on: 'pod', at: 'side', angle: 270 },
      { id: 'shield', part: 'shield-m', on: 'pod' },
      { id: 'sep', part: 'dec-m', on: 'shield' },
      { id: 't1', part: 'tank-m-2000', on: 'sep' },
      { id: 't2', part: 'tank-m-2000', on: 't1' },
      { id: 'eng', part: 'eng-swivel', on: 't2' },
      { id: 'fin', part: 'fin-m', on: 'eng', at: 'side', count: 4 },
    ],
    stages: [['eng'], ['sep'], ['chute']],
  };
  /** One crewed hop above the atmosphere, collecting whatever science is new on the way. */
  const hop = (who: string): void => {
    p.launch(lab, [who]);
    p.my('crew', { action: 'crew_report' });
    p.my('upload_program', {
      program: {
        phases: [
          { do: ['stage'], throttle: 'clamp(2.2/max(twr,0.1),0.2,1)', pitch: 89, heading: 90, until: 'apoapsis > 90000 || flameout == 1' },
          { throttle: 0, attitude: 'surface_prograde', until: 'altitude > 70500' },
        ],
      },
    });
    p.until('altitude > 6000');
    p.my('crew', { action: 'crew_report' });
    p.until('altitude > 25000');
    p.my('crew', { action: 'crew_report' });
    p.until('altitude > 70500');
    p.my('advance', { seconds: 1 });
    p.my('science', { action: 'run' });
    p.my('crew', { action: 'crew_report' });
    p.my('crew', { action: 'eva_report' });
    p.home();
  };
  const satellite = (c: any): void => {
    take(c.id);
    const { pe, ap, inc } = c.params ?? (u().campaign!.contracts.find((x) => x.id === c.id)!.params as Record<string, number>);
    p.launch(probe(false));
    p.my('autopilot', { mode: 'ascent', altitude: 90000, inclination: inc });
    p.finish();
    if (ap > 95000) p.node('plan_maneuver', { kind: 'set_apoapsis', at: 'periapsis', value: ap });
    if (pe > 92000) p.node('plan_maneuver', { kind: 'set_periapsis', at: 'apoapsis', value: pe });
    p.my('advance', { seconds: 300, stop_on: 'none' });
    if (p.my('get_status').link !== 'NO SIGNAL') {
      p.my('science', { action: 'run' });
      p.my('science', { action: 'transmit' });
    }
  };
  hop('Cyrus');
  for (let turn = 0; turn < 60 && u().ut < 200 * 21549; turn++) {
    for (const t of ['docking', 'propulsion', 'electronics', 'landing', 'habitation']) p.s.call('research', { action: 'unlock', id: t });
    if (['first', 'steady', 'established', 'research', 'reserve'].every(goal)) break;
    const l = offers(),
      full = (id: number): any => u().campaign!.contracts.find((x) => x.id === id)!;
    const sat = l
        .filter((c) => full(c.id).type === 'satellite' && full(c.id).params.inc < 60 && full(c.id).params.ap < 3e6)
        .sort((a, b) => b.reward - a.reward)[0],
      ride = l.find((c) => full(c.id).type === 'passengers' && full(c.id).params.place === 'tellus:space');
    const lunar = l.find((c) => full(c.id).type === 'science' && full(c.id).params.body === 'luma'),
      home = l.find((c) => full(c.id).type === 'science' && full(c.id).params.body === 'tellus' && full(c.id).params.amount < 14);
    try {
      if (home) take(home.id);
      if (sat) satellite(sat);
      else if (ride) {
        take(ride.id);
        for (let i = 0; i < full(ride.id).params.count; i++) hop(['Cyrus', 'Farah', 'Ivo'][i % 3]);
      } else if (home) hop('Farah');
      else if (lunar && !goal('beyond')) {
        take(lunar.id);
      } else wait(2);
    } catch (e) {
      if (process.env.FP_DEBUG) console.error('agency:', (e as Error).message.slice(0, 200));
      if (/funds remain/.test((e as Error).message)) throw e;
      wait(1);
    }
    // A probe past Luma serves both its science contracts and the outward goal.
    if (!goal('beyond') && u().campaign!.contracts.some((c) => c.state === 'active' && c.type === 'science' && c.params.body === 'luma'))
      moonProbe(p, probe(true));
  }
  for (let i = 0; i < 40 && !p.s.report().objectives.every((o) => o.done); i++) {
    const c = offers().find((x) => {
      const f = u().campaign!.contracts.find((q) => q.id === x.id)!;
      return f.type === 'science' && f.params.body === 'luma';
    });
    if (c) {
      take(c.id);
      moonProbe(p, probe(true));
    } else wait(4);
  }
}
function moonProbe(p: Pilot, d: Design): void {
  d.parts.push({ id: 'goo', part: 'goo', on: 'tank2', at: 'side', count: 4, angle: 45 });
  p.launch(d);
  p.ascend(90000);
  p.node('plan_transfer', { target: 'luma', periapsis: 30000 });
  p.trim('luma', 30000, 3600);
  p.arrive('luma');
  p.report();
  p.node('plan_maneuver', { kind: 'circularize', at: 'periapsis' });
  for (let i = 0; i < 6; i++) {
    p.report();
    p.my('advance', { seconds: 700, stop_on: 'none' });
  }
}

type Solve = (p: Pilot) => void;
export const REFERENCE: Record<string, { assist: Assist; fly: Solve }> = {
  hop: {
    assist: 'manual',
    fly: (p) => {
      p.launch('Hopper');
      p.my('set_controls', { attitude: 'up' });
      p.my('stage');
      p.until('flameout == 1', 100);
      p.my('stage');
      p.my('part_action', { action: 'chutes' });
      p.until('landed == 1', 3000);
      p.my('recover_vessel');
    },
  },
  space: {
    assist: 'manual',
    fly: (p) => {
      p.launch('Pathfinder');
      p.my('upload_program', {
        program: {
          autostage: true,
          phases: [
            { do: ['stage'], throttle: 1, pitch: 88, heading: 90, until: 'apoapsis > 82000' },
            { throttle: 0, attitude: 'surface_prograde', until: 'altitude > 70500' },
          ],
        },
      });
      p.finish();
      p.my('advance', { seconds: 5 });
      p.my('crew', { action: 'crew_report' });
      p.my('crew', { action: 'eva_report' });
      p.home();
    },
  },
  orbit: {
    assist: 'manual',
    fly: (p) => {
      p.launch('Courier');
      p.my('upload_program', { program: ASCENT(100000) });
      p.finish();
    },
  },
  'crew-orbit': {
    assist: 'standard',
    fly: (p) => {
      p.launch('Pathfinder');
      p.my('upload_program', { program: ASCENT(90000) });
      p.finish();
      // Burn where the entry arc ends at the launch site: about 135 degrees of longitude downrange.
      p.until('longitude > -137 && longitude < -135', 9000);
      p.node('plan_maneuver', { kind: 'set_periapsis', at: 'now', value: 28000 });
      p.home();
    },
  },
  sync: {
    assist: 'full',
    fly: (p) => {
      p.launch('Courier');
      p.ascend(100000);
      // Leave low orbit so the slow half-orbit ends over the launch site.
      p.until('longitude > -103 && longitude < -101', 20000);
      p.node('plan_maneuver', { kind: 'set_apoapsis', at: 'now', value: 2863500 });
      p.node('plan_maneuver', { kind: 'set_period', at: 'apoapsis', value: 21549 });
      p.my('advance', { seconds: 100 });
    },
  },
  docking: {
    assist: 'full',
    fly: (p) => {
      p.launch(
        {
          name: 'Ferry',
          parts: [
            { id: 'pod', part: 'pod-1' },
            { id: 'port', part: 'dock-m', on: 'pod', at: 'top' },
            { id: 'pchute', part: 'chute-side', on: 'pod', at: 'side', count: 2 },
            { id: 'brain', part: 'probe-m', on: 'pod' },
            { id: 'shield', part: 'shield-m', on: 'brain' },
            { id: 'sep2', part: 'dec-m', on: 'shield' },
            { id: 'mono', part: 'mono-m', on: 'sep2', fill: 0.4 },
            { id: 'tank2', part: 'tank-m-2000', on: 'mono' },
            { id: 'tank2b', part: 'tank-m-1000', on: 'tank2' },
            { id: 'eng2', part: 'eng-loft', on: 'tank2b' },
            { id: 'rcs', part: 'rcs-quad', on: 'tank2', at: 'side', count: 4, angle: 45, offset: 0.4 },
            { id: 'solar', part: 'solar-s', on: 'tank2', at: 'side', count: 4 },
            { id: 'sep1', part: 'dec-m', on: 'eng2' },
            { id: 'tank1', part: 'tank-m-4000', on: 'sep1' },
            { id: 'tank1b', part: 'tank-m-4000', on: 'tank1' },
            { id: 'eng1', part: 'eng-swivel', on: 'tank1b' },
            { id: 'fin', part: 'fin-l', on: 'eng1', at: 'side', count: 4 },
            { id: 'sideDec', part: 'dec-side', on: 'tank1b', at: 'side', count: 2, angle: 45, offset: 0.6 },
            { id: 'srb', part: 'srb-l', on: 'sideDec' },
            { id: 'cone', part: 'nose-m', on: 'srb', at: 'top' },
          ],
          stages: [['eng1', 'srb'], ['sideDec'], ['sep1', 'eng2'], ['sep2'], ['pchute']],
        },
        1,
      );
      p.ascend(90000);
      p.my('set_target', { target: 'station', port: 'port' });
      p.my('autopilot', { mode: 'rendezvous' });
      p.finish();
      p.my('autopilot', { mode: 'dock' });
      const r = p.my('advance', { seconds: 4000 });
      if (!/docked/.test(r.reason)) throw new Error(r.reason + ' ' + r.events.join('|'));
      const all = p.do('get_status').vessels ?? [],
        host = (all.length ? all : [p.do('get_status')])[0].id;
      const who = p.s.sim.u.vessels.find((v) => v.id === host)!.parts.flatMap((x) => x.crew)[0],
        hub = p.s.sim.u.vessels.find((v) => v.id === host)!.parts.find((x) => x.id.endsWith('hub'))!.id;
      p.do('crew', { vessel: host, action: 'transfer', name: who, to_part: hub });
      p.do('part_action', { vessel: host, action: 'undock' });
      p.v = p.s.sim.u.vessels.find((v) => v.parts.some((x) => x.def === 'pod-1'))!.id;
      p.my('advance', { seconds: 60 });
      p.my('translate', { forward: -1 });
      p.my('advance', { seconds: 120 });
      p.node('plan_maneuver', { kind: 'set_periapsis', at: 'ut:' + (p.s.sim.u.ut + 200), value: 28000 });
      p.home();
    },
  },
  rescue: {
    assist: 'full',
    fly: (p) => {
      p.launch(
        {
          name: 'Rescuer',
          parts: [
            { id: 'pod', part: 'pod-1' },
            { id: 'chute', part: 'chute-nose', on: 'pod', at: 'top' },
            { id: 'brain', part: 'probe-m', on: 'pod' },
            { id: 'shield', part: 'shield-m', on: 'brain' },
            { id: 'sep2', part: 'dec-m', on: 'shield' },
            { id: 'tank2', part: 'tank-m-4000', on: 'sep2' },
            { id: 'eng2', part: 'eng-loft', on: 'tank2' },
            { id: 'solar', part: 'solar-s', on: 'tank2', at: 'side', count: 4 },
            { id: 'sep1', part: 'dec-m', on: 'eng2' },
            { id: 'tank1', part: 'tank-m-4000', on: 'sep1' },
            { id: 'tank1b', part: 'tank-m-4000', on: 'tank1' },
            { id: 'eng1', part: 'eng-swivel', on: 'tank1b' },
            { id: 'fin', part: 'fin-l', on: 'eng1', at: 'side', count: 4 },
            { id: 'sideDec', part: 'dec-side', on: 'tank1b', at: 'side', count: 2, angle: 45, offset: 0.6 },
            { id: 'srb', part: 'srb-l', on: 'sideDec' },
            { id: 'cone', part: 'nose-m', on: 'srb', at: 'top' },
          ],
          stages: [['eng1', 'srb'], ['sideDec'], ['sep1', 'eng2'], ['sep2'], ['chute']],
        },
        0,
      );
      p.ascend(90000);
      p.my('set_target', { target: 'stranded' });
      p.node('plan_maneuver', { kind: 'match_plane' });
      p.my('autopilot', { mode: 'rendezvous' });
      p.finish();
      p.do('crew', { vessel: 'stranded', action: 'transfer', name: 'Lena', to_vessel: p.v });
      p.my('advance', { seconds: 30 });
      p.node('plan_maneuver', { kind: 'set_periapsis', at: 'apoapsis', value: 28000 });
      p.home();
    },
  },
  'luma-flyby': {
    assist: 'standard',
    fly: (p) => {
      p.launch('Prospector');
      p.my('upload_program', { program: ASCENT(90000) });
      p.finish();
      p.node('plan_transfer', { target: 'luma', periapsis: 30000 });
      p.trim('luma', 30000, 3600);
      p.until('altitude < 200000 && periapsis < 60000 && apoapsis > 1e29', 2e5);
      p.my('science', { action: 'run' });
      p.until('altitude < 59000', 1e5);
      p.until('link == 1', 1e5);
      p.my('science', { action: 'transmit' });
    },
  },
  'luma-lander': {
    assist: 'full',
    fly: (p) => {
      p.launch('Prospector');
      p.ascend(90000);
      p.node('plan_transfer', { target: 'luma', periapsis: 25000 });
      p.trim('luma', 25000, 3600);
      p.until('apoapsis > 1e29 && altitude < 2000000', 2e5);
      p.node('plan_maneuver', { kind: 'circularize', at: 'periapsis' });
      p.until('link == 1');
      const face = p.do('get_body', { body: 'luma' }).longitude_facing_parent,
        site = p.do('get_body', { body: 'luma', latitude: 0, longitude: face, range: 5 }).terrain.gentlest_sites[0];
      p.my('autopilot', { mode: 'land', latitude: site.latitude, longitude: site.longitude });
      p.finish(20000);
      p.my('science', { action: 'run' });
      p.until('link == 1', 2e5);
      p.my('science', { action: 'transmit' });
    },
  },
  'luma-crew': {
    assist: 'full',
    fly: (p) => {
      p.launch('Selene', 3);
      p.ascend(90000);
      p.node('plan_transfer', { target: 'luma', periapsis: 25000 });
      p.trim('luma', 25000, 3600);
      p.until('apoapsis > 1e29 && altitude < 2000000', 2e5);
      p.node('plan_maneuver', { kind: 'circularize', at: 'periapsis' });
      p.until('link == 1');
      p.my('autopilot', { mode: 'land' });
      p.finish(20000);
      p.my('crew', { action: 'sample' });
      p.my('crew', { action: 'flag' });
      p.ascend(20000);
      p.node('plan_transfer', { target: 'tellus', periapsis: 30000 });
      p.until('altitude > 3000000 && apoapsis < 1e29', 4e5);
      p.trim('tellus', 30000, 600);
      p.home();
    },
  },
  lifeboat: {
    assist: 'standard',
    fly: (p) => {
      p.v = 'odyssey';
      p.trim('tellus', 32000, 600);
      p.my('get_trajectory');
      p.until('gravity < 0.05 && vertical_speed < 0 && altitude > 5000000 && periapsis < 1000000', 1e6);
      p.trim('tellus', 32000, 300);
      p.home();
    },
  },
  'rusk-orbit': {
    assist: 'full',
    fly: (p) => {
      p.launch('Voyager');
      toRusk(p, 120000);
      p.node('plan_maneuver', { kind: 'set_apoapsis', at: 'periapsis', value: 3000000 });
      p.report();
    },
  },
  constellation: {
    assist: 'full',
    fly: (p) => {
      const ids: string[] = [],
        P = 2 * Math.PI * Math.sqrt(1.8e6 ** 3 / 3.5316e12);
      for (let i = 0; i < 3; i++) {
        p.launch('Courier');
        p.ascend(100000);
        p.node('plan_maneuver', { kind: 'set_apoapsis', at: 'periapsis', value: 1200000 });
        p.node('plan_maneuver', { kind: 'circularize', at: 'apoapsis' });
        const lon = (v: string): number => p.do('get_status', { vessel: v }).position.longitude;
        if (i) {
          // Drift to the slot over four slightly short or long revolutions.
          const shift = ((((lon(p.v) - lon(ids[0]) - 120 * i + 540) % 360) + 360) % 360) - 180,
            T = P * (1 + shift / 360 / 4);
          const r = p.node('plan_maneuver', { kind: 'set_period', at: 'now', value: T });
          p.node('plan_maneuver', { kind: 'set_period', at: 'ut:' + (r.node.ut + 4 * T), value: P });
        } else p.node('plan_maneuver', { kind: 'set_period', at: 'now', value: P });
        ids.push(p.v);
      }
    },
  },
  farside: {
    assist: 'full',
    fly: (p) => {
      p.launch('Courier');
      p.ascend(100000);
      toLuma(p, 600000);
      const relay = p.v;
      p.launch('Prospector');
      p.ascend(90000);
      toLuma(p, 25000);
      p.my('autopilot', { mode: 'land', latitude: 0, longitude: p.do('get_briefing').data.farsideLongitude });
      p.finish(30000);
      p.report();
      void relay;
    },
  },
  'pip-sample': {
    assist: 'full',
    fly: (p) => {
      p.launch({
        name: 'Icebreaker',
        parts: [
          { id: 'core', part: 'probe-m' },
          { id: 'chute', part: 'chute-nose', on: 'core', at: 'top' },
          { id: 'thermo', part: 'thermometer', on: 'core', at: 'side' },
          { id: 'grav', part: 'gravimeter', on: 'core', at: 'side', angle: 90 },
          { id: 'ant', part: 'ant-s', on: 'core', at: 'side', angle: 180 },
          { id: 'bat', part: 'bat-s', on: 'core', at: 'side', count: 4, angle: 240, offset: 0.05 },
          { id: 'shield', part: 'shield-m', on: 'core' },
          { id: 'sep3', part: 'dec-m', on: 'shield' },
          { id: 'tankL', part: 'tank-m-2000', on: 'sep3' },
          { id: 'engL', part: 'eng-loft', on: 'tankL' },
          { id: 'leg', part: 'leg-m', on: 'tankL', at: 'side', count: 4, offset: -0.5 },
          { id: 'solar', part: 'solar-s', on: 'tankL', at: 'side', count: 6, angle: 20, offset: 0.4 },
          { id: 'sep2', part: 'dec-m', on: 'engL' },
          { id: 'tank2', part: 'tank-m-4000', on: 'sep2' },
          { id: 'eng2', part: 'eng-loft', on: 'tank2' },
          { id: 'sep1', part: 'dec-m', on: 'eng2' },
          { id: 'tank1', part: 'tank-m-4000', on: 'sep1' },
          { id: 'tank1b', part: 'tank-m-4000', on: 'tank1' },
          { id: 'eng1', part: 'eng-swivel', on: 'tank1b' },
          { id: 'fin', part: 'fin-l', on: 'eng1', at: 'side', count: 4 },
          { id: 'sideDec', part: 'dec-side', on: 'tank1b', at: 'side', count: 2, angle: 45, offset: 0.6 },
          { id: 'srb', part: 'srb-l', on: 'sideDec' },
          { id: 'cone', part: 'nose-m', on: 'srb', at: 'top' },
        ],
        stages: [['eng1', 'srb'], ['sideDec'], ['sep1', 'eng2'], ['sep2', 'engL'], ['sep3'], ['chute']],
      });
      p.ascend(90000);
      p.node('plan_transfer', { target: 'pip', periapsis: 15000 });
      p.trim('pip', 15000, 3600);
      p.arrive('pip');
      p.trim('pip', 15000, 600);
      p.node('plan_maneuver', { kind: 'circularize', at: 'periapsis' });
      p.until('link == 1');
      const site = p.do('get_body', { body: 'pip', latitude: 5, longitude: 40 }).terrain.gentlest_sites[0];
      p.my('autopilot', { mode: 'land', latitude: site.latitude, longitude: site.longitude });
      p.finish(1e5);
      p.until('link == 1', 2e5);
      p.my('science', { action: 'run' });
      p.ascend(12000);
      p.node('plan_transfer', { target: 'tellus', periapsis: 30000 });
      p.arrive('tellus');
      p.trim('tellus', 30000, 3000);
      p.home();
    },
  },
  'rusk-lander': {
    assist: 'full',
    fly: (p) => {
      p.launch({
        name: 'Dustdevil',
        parts: [
          { id: 'core', part: 'probe-m' },
          { id: 'cap', part: 'nose-m', on: 'core', at: 'top' },
          { id: 'tankP', part: 'tank-m-2000', on: 'core' },
          { id: 'engP', part: 'eng-loft', on: 'tankP' },
          { id: 'dish', part: 'ant-l', on: 'core', at: 'side', count: 2 },
          { id: 'rtg', part: 'rtg', on: 'core', at: 'side', count: 2, angle: 90 },
          { id: 'bat', part: 'bat-s', on: 'tankP', at: 'side', count: 4, angle: 45, offset: 0.6 },
          { id: 'leg', part: 'leg-m', on: 'tankP', at: 'side', count: 4, offset: -0.5 },
          { id: 'pchute', part: 'chute-side', on: 'tankP', at: 'side', count: 2, angle: 22, offset: 0.6 },
          { id: 'thermo', part: 'thermometer', on: 'core', at: 'side', angle: 45 },
          { id: 'grav', part: 'gravimeter', on: 'core', at: 'side', angle: 135 },
          { id: 'seis', part: 'seismometer', on: 'core', at: 'side', angle: 225 },
          { id: 'baro', part: 'barometer', on: 'core', at: 'side', angle: 315 },
          { id: 'spec', part: 'spectrometer', on: 'core', at: 'side', angle: 20 },
          { id: 'sep3', part: 'dec-m', on: 'engP' },
          { id: 'tank3', part: 'tank-m-4000', on: 'sep3' },
          { id: 'eng3', part: 'eng-loft', on: 'tank3' },
          { id: 'sep2', part: 'dec-m', on: 'eng3' },
          { id: 'adapt', part: 'adapter-ml', on: 'sep2' },
          { id: 'tank1', part: 'tank-l-16000', on: 'adapt' },
          { id: 'tank1b', part: 'tank-l-4000', on: 'tank1' },
          { id: 'eng1', part: 'eng-skip', on: 'tank1b' },
          { id: 'fin', part: 'fin-l', on: 'tank1b', at: 'side', count: 4 },
        ],
        stages: [['eng1'], ['sep2', 'eng3'], ['sep3', 'engP'], ['pchute']],
      });
      toRusk(p, 80000);
      p.node('plan_maneuver', { kind: 'set_apoapsis', at: 'periapsis', value: 400000 });
      for (;;) {
        const st = p.my('get_parts');
        if (st.stages.length <= 1) break;
        p.until('link == 1', 1e5);
        p.my('stage');
      }
      p.until('link == 1', 1e5);
      p.my('autopilot', { mode: 'land' });
      p.finish(1e5);
      p.report();
    },
  },
  resupply: {
    assist: 'full',
    fly: (p) => {
      p.launch(freighter('Mule', [{ id: 'food', part: 'supplies-m', on: 'brain', fill: 0.5 }], 'food'));
      p.ascend(90000);
      dockWith(p, 'station');
      p.do('transfer_resource', {
        vessel: p.v,
        resource: 'supplies',
        from: 'food',
        to: p.has('station:store') ? 'station:store' : 'store',
      });
      while (p.s.sim.u.ut < 10.1 * 21549) p.do('advance', { vessel: p.v, seconds: 50000 });
    },
  },
  depot: {
    assist: 'full',
    fly: (p) => {
      for (let i = 0; i < 3; i++) {
        p.launch(freighter(`Tanker-${i}`, [{ id: 'cargo', part: 'tank-m-2000', on: 'brain' }], 'cargo'));
        p.ascend(90000);
        dockWith(p, 'depot');
        const bulk = p.has('depot:bulk') ? 'depot:bulk' : 'bulk',
          spare = p.fuel('tank2') - 150;
        if (p.fuel('cargo') > 1) p.my('transfer_resource', { resource: 'methalox', from: 'cargo', to: bulk });
        if (spare > 1) p.my('transfer_resource', { resource: 'methalox', from: 'tank2', to: bulk, amount: spare });
        if (p.s.report().objectives.every((o) => o.done)) return;
        p.do('part_action', { vessel: p.v, action: 'undock' });
        p.v = p.s.sim.u.vessels.find((v) => v.parts.some((x) => x.id === 'brain'))!.id;
        p.my('advance', { seconds: 60 });
        p.my('translate', { forward: -2 });
        p.my('advance', { seconds: 200 });
        p.my('set_controls', { attitude: 'retrograde' });
        p.my('advance', { seconds: 120 });
        p.my('set_controls', { attitude: 'retrograde', throttle: 1 });
        p.my('advance', { seconds: 30, stop_on: 'none' });
      }
    },
  },
  'dead-bird': {
    assist: 'full',
    fly: (p) => {
      p.launch(
        {
          name: 'Wrench',
          parts: [
            { id: 'pod', part: 'pod-1' },
            { id: 'chute', part: 'chute-nose', on: 'pod', at: 'top' },
            { id: 'shield', part: 'shield-m', on: 'pod' },
            { id: 'sep2', part: 'dec-m', on: 'shield' },
            { id: 'tank2', part: 'tank-m-4000', on: 'sep2' },
            { id: 'eng2', part: 'eng-loft', on: 'tank2' },
            { id: 'solar', part: 'solar-s', on: 'tank2', at: 'side', count: 4 },
            ...BASE,
          ],
          stages: [['eng1', 'srb'], ['sideDec'], ['sep1', 'eng2'], ['sep2'], ['chute']],
        },
        ['Bex'],
      );
      p.ascend(90000);
      p.my('set_target', { target: 'argus' });
      p.node('plan_maneuver', { kind: 'match_plane' });
      p.my('autopilot', { mode: 'rendezvous' });
      p.finish();
      for (let i = 0; i < 8 && p.my('get_status').target.distance > 55; i++) {
        p.my('set_controls', { attitude: 'target', throttle: 0 });
        p.until('pointing_error < 1', 300);
        p.my('set_controls', { attitude: 'target', throttle: 0.05 });
        p.until('target_closing > 0.6', 60);
        p.my('set_controls', { attitude: 'target_retrograde', throttle: 0 });
        p.my('advance', { seconds: 45 });
        p.my('autopilot', { mode: 'match' });
        p.finish();
      }
      for (const part of ['panel', 'dish', 'relay']) p.my('crew', { action: 'repair', to_vessel: 'argus', to_part: part });
      p.my('advance', { seconds: 3000, stop_on: 'failures' });
      p.node('plan_maneuver', { kind: 'set_periapsis', at: 'now', value: 28000 });
      p.home();
    },
  },
  'storm-watch': {
    assist: 'full',
    fly: (p) => {
      const d = structuredClone(p.do('list_designs', { name: 'Selene' }).design) as Design;
      d.name = 'Umbra';
      d.parts.splice(2, 1, { id: 'haven', part: 'shelter', on: 'pod' }, { id: 'shield', part: 'shield-l', on: 'haven' });
      d.parts.find((x) => x.id === 'tankL')!.fill = 0.7;
      d.parts = d.parts.filter((x) => x.id !== 'leg');
      p.launch(d, 3);
      p.ascend(90000);
      p.node('plan_transfer', { target: 'luma', periapsis: 25000 });
      p.trim('luma', 25000, 3600);
      p.arrive('luma');
      p.node('plan_maneuver', { kind: 'circularize', at: 'periapsis' });
      p.my('set_controls', { attitude: 'anti_sun' });
      p.my('advance', { seconds: 26500, stop_on: 'none' });
      p.node('plan_transfer', { target: 'tellus', periapsis: 30000 });
      p.my('set_controls', { attitude: 'anti_sun' });
      p.arrive('tellus');
      p.trim('tellus', 30000, 600);
      p.my('set_controls', { attitude: 'anti_sun' });
      p.home();
      while (p.s.sim.u.ut < 3.6 * 21549) p.do('advance', { seconds: 10000 });
    },
  },
  homestead: {
    assist: 'full',
    fly: (p) => {
      p.launch({
        name: 'Pioneer',
        parts: [
          { id: 'core', part: 'probe-m' },
          { id: 'cap', part: 'nose-m', on: 'core', at: 'top' },
          { id: 'ant', part: 'ant-s', on: 'core', at: 'side' },
          { id: 'scan', part: 'scanner', on: 'core', at: 'side', angle: 180 },
          { id: 'bank', part: 'bat-m', on: 'core' },
          { id: 'refine', part: 'refinery', on: 'bank' },
          { id: 'ore', part: 'ore-tank', on: 'refine' },
          { id: 'wide', part: 'adapter-ml', on: 'ore' },
          { id: 'tankL', part: 'tank-l-8000', on: 'wide' },
          { id: 'engL', part: 'eng-zephyr', on: 'tankL' },
          { id: 'leg', part: 'leg-l', on: 'tankL', at: 'side', count: 4, offset: -0.6 },
          { id: 'drill', part: 'drill', on: 'tankL', at: 'side', count: 2, angle: 45 },
          { id: 'sun', part: 'solar-l', on: 'tankL', at: 'side', count: 2, angle: 0, offset: 0.6 },
          { id: 'sep2', part: 'dec-l', on: 'engL' },
          { id: 'tank2', part: 'tank-l-16000', on: 'sep2' },
          { id: 'eng2', part: 'eng-skip', on: 'tank2' },
          { id: 'sep1', part: 'dec-l', on: 'eng2' },
          { id: 'tank1', part: 'tank-l-32000', on: 'sep1' },
          { id: 'eng1', part: 'eng-main', on: 'tank1' },
          { id: 'fin', part: 'fin-l', on: 'eng1', at: 'side', count: 6 },
        ],
        stages: [['eng1'], ['sep1', 'eng2'], ['sep2', 'engL']],
      });
      p.ascend(90000);
      p.my('part_action', { action: 'solar_open' });
      p.node('plan_transfer', { target: 'luma', periapsis: 25000 });
      p.trim('luma', 25000, 3600, { inclination: 90 });
      p.arrive('luma');
      p.trim('luma', 25000, 600, { inclination: 90 });
      p.node('plan_maneuver', { kind: 'circularize', at: 'periapsis' });
      p.report();
      const face = p.do('get_body', { body: 'luma' }).longitude_facing_parent,
        site = p.do('get_body', { body: 'luma', latitude: 0, longitude: face, range: 30 }).terrain.richest_nearby[0];
      p.my('autopilot', { mode: 'land', latitude: site.latitude, longitude: site.longitude });
      p.finish(2e5);
      p.until('link == 1 && charge > 0.5', 1e6);
      p.my('part_action', { action: 'activate', part: 'drill' });
      p.my('part_action', { action: 'activate', part: 'refine' });
      const at = p.s.sim.u.ut;
      while ((p.s.sim.u.flags.refined ?? 0) < 620 && p.s.sim.u.ut < at + 8e5) p.my('advance', { seconds: 5000, stop_on: 'none' });
      p.until('link == 1 && charge > 0.5', 1e6);
      p.my('part_action', { action: 'shutdown', part: 'drill' });
      p.my('part_action', { action: 'shutdown', part: 'refine' });
      p.ascend(20000);
    },
  },
  deflection: {
    assist: 'full',
    fly: (p) => {
      p.launch({
        name: 'Shepherd',
        parts: [
          { id: 'brain', part: 'probe-m' },
          { id: 'claw', part: 'claw', on: 'brain', at: 'top' },
          { id: 'wheel', part: 'wheel-m', on: 'brain' },
          { id: 'mono', part: 'mono-m', on: 'wheel', fill: 0.6 },
          { id: 'tank2', part: 'tank-m-4000', on: 'mono' },
          { id: 'eng2', part: 'eng-loft', on: 'tank2' },
          { id: 'rcs', part: 'rcs-quad', on: 'tank2', at: 'side', count: 4, angle: 45, offset: 1 },
          { id: 'solar', part: 'solar-s', on: 'tank2', at: 'side', count: 6 },
          { id: 'ant', part: 'ant-s', on: 'brain', at: 'side' },
          ...BASE,
        ],
        stages: [['eng1', 'srb'], ['sideDec'], ['sep1', 'eng2']],
      });
      p.ascend(90000);
      p.my('set_target', { target: 'bolide', port: 'rock' });
      p.my('autopilot', { mode: 'rendezvous' });
      p.finish();
      p.my('autopilot', { mode: 'dock' });
      p.docked(6000);
      p.my('set_controls', { attitude: 'prograde' });
      p.node('plan_maneuver', { kind: 'set_periapsis', at: 'now', value: 120000 });
      p.my('advance', { seconds: 11.2 * 21549 - p.s.sim.u.ut, stop_on: 'none' });
    },
  },
  campaign: { assist: 'full', fly: agency },
  'grand-tour': {
    assist: 'full',
    fly: (p) => {
      // Stock probe with larger tanks.
      const d = structuredClone(p.do('list_designs', { name: 'Voyager' }).design) as Design;
      d.name = 'Voyager XL';
      for (const x of d.parts) {
        if (x.id === 'tankP') x.part = 'tank-m-2000';
        if (x.id === 'eng1') x.on = 'tank1b';
        if (x.id === 'fin') {
          x.part = 'fin-l';
        }
      }
      d.parts.splice(
        d.parts.findIndex((x) => x.id === 'eng1'),
        0,
        { id: 'tank1b', part: 'tank-l-8000', on: 'tank1' },
      );
      p.launch(d);
      p.ascend(90000);
      p.my('part_action', { action: 'antennas' });
      p.node('plan_transfer', { target: 'goliath', periapsis: 3000000 });
      p.arrive('aurel');
      p.trim('goliath', 3000000, 1e6);
      p.my('advance', { seconds: 1e7 });
      p.trim('goliath', 3000000, 1e5);
      p.arrive('goliath');
      p.trim('goliath', 3000000, 5000, { inclination: 0 });
      p.node('plan_maneuver', { kind: 'set_apoapsis', at: 'periapsis', value: 120000000 });
      for (const m of ['nerei', 'frost', 'boulder']) {
        if (p.s.report().objectives.every((x) => x.done)) break;
        try {
          p.until('link == 1', 1e6);
          // A flyby can throw the probe out again: recapture at the next periapsis.
          const o = p.my('get_status').orbit;
          if (o.eccentricity >= 1)
            p.node('plan_maneuver', { kind: 'set_apoapsis', at: o.eta_periapsis > 60 ? 'periapsis' : 'now', value: 120000000 });
          p.node('plan_transfer', { target: m, periapsis: 80000 });
          p.arrive(m);
          p.trim(m, 80000, 600);
          p.report();
          p.arrive('goliath');
        } catch (e) {
          p.my('remove_nodes');
          if (m === 'boulder') throw e;
        }
      }
    },
  },
};

export function runReference(
  id: string,
  seed = 1,
  logDir: string | null = null,
  realism: RealismName = 'classic',
): Report & { toolCalls: number; toolErrors: number; error: string | null; log: string | null } {
  const r = REFERENCE[id],
    s = new Session({ mission: id, assist: r.assist, seed, realism, logDir });
  let error: string | null = null;
  try {
    r.fly(new Pilot(s));
  } catch (e) {
    error = (e as Error).message;
  }
  if (error && process.env.FP_DEBUG)
    console.error(
      s.sim.u.events
        .slice(-15)
        .map((e) => `${e.ut.toFixed(0)} ${e.vessel} ${e.type} ${e.msg}`)
        .join('\n'),
    );
  s.call('finish_mission', {});
  return { ...s.report(), error, log: s.logFile };
}
