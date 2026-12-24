import type { Design } from '../core/design.ts';

/** Anything that answers tool calls: a session, or a client on the other side of a connection. */
export interface Caller {
  call(tool: string, args: unknown): { ok: boolean; text: string; data?: any };
}

/** Scripted pilot limited to the public tools. */
export class Pilot {
  c: Caller;
  v = '';
  constructor(c: Caller) {
    this.c = c;
  }
  do(tool: string, args: Record<string, unknown> = {}): any {
    let r = this.c.call(tool, args);
    if (!r.ok && r.text.startsWith('NO SIGNAL')) {
      this.until('link == 1', 1e6);
      r = this.c.call(tool, args);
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
  /** Launches as soon as the pad is open. */
  lift(design: string | Design, crew?: number | string[]): void {
    const closed = this.do('get_briefing').pad_closed_until_ut;
    if (closed) this.do('advance', { seconds: closed - this.now() + 1, stop_on: 'none' });
    this.launch(design, crew);
  }
  /** Leaves a docked vessel, backs away and brings the spent stage down. */
  leave(): void {
    const own = this.do('part_action', { vessel: this.v, action: 'undock' });
    this.v = own.vessels?.find((x: string) => /^v\d+/.test(x))?.split(' ')[0] ?? this.v;
    this.my('advance', { seconds: 60 });
    this.my('translate', { forward: -2 });
    this.my('advance', { seconds: 200 });
    this.my('set_controls', { attitude: 'retrograde' });
    this.my('advance', { seconds: 120 });
    this.my('set_controls', { attitude: 'retrograde', throttle: 1 });
    this.my('advance', { seconds: 30, stop_on: 'none' });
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
      if (
        gone ||
        /\] (crew_lost|autopilot_failed|node_missed|mission_failed):/.test(log) ||
        (/power_out/.test(r.reason) && /uncontrollable/.test(log))
      )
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
    // The reply names the vessel that now holds both.
    const into = r.events.map((e: string) => /is now part of (\S+)\.$/.exec(e)?.[1]).find(Boolean);
    if (into) this.v = into;
  }
  has(part: string): boolean {
    return this.my('get_parts').parts.some((x: string) => x.startsWith(part + ':'));
  }
  /** Propellant in one part, or in the whole vessel. */
  fuel(part?: string): number {
    if (part === undefined) return Number(/^[\d.]+/.exec(this.my('get_status').resources.methalox ?? '0')?.[0] ?? 0);
    const line = this.my('get_parts').parts.find((x: string) => x.startsWith(part + ':')) ?? '';
    return Number(/methalox ([\d.]+)/.exec(line)?.[1] ?? 0);
  }
  now(): number {
    return this.do('get_briefing').ut;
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
  /** Matches the target's orbital plane unless it already does. */
  plane(): void {
    const r = this.c.call('plan_maneuver', { vessel: this.v, kind: 'match_plane' });
    if (r.ok) this.burn();
    else if (!/already match/.test(r.text)) throw new Error(`plan_maneuver: ${r.text}`);
  }
  /** Trims arrival at a body with a small burn after `wait` seconds. */
  trim(body: string, periapsis: number, wait: number, extra: Record<string, unknown> = {}): void {
    const r = this.my('optimize_node', { body, periapsis, start_ut: this.now() + wait, ...extra });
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

export const ASCENT = (apo: number): Record<string, unknown> => ({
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

export const toLuma = (p: Pilot, periapsis: number): void => {
  p.node('plan_transfer', { target: 'luma', periapsis });
  p.trim('luma', periapsis, 3600);
  p.arrive('luma');
  p.node('plan_maneuver', { kind: 'circularize', at: 'periapsis' });
  p.until('link == 1', 1e5);
};

/** Two-stage launcher with solid boosters used under several payloads. */
export const BASE: Design['parts'] = [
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
export const freighter = (name: string, cargo: Design['parts'], last: string): Design => ({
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
export const dockWith = (p: Pilot, id: string): void => {
  p.my('set_target', { target: id, port: 'port' });
  p.my('autopilot', { mode: 'rendezvous' });
  p.finish();
  p.my('autopilot', { mode: 'dock' });
  p.docked(5000);
};
