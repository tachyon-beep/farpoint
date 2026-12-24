import { randomBytes } from 'node:crypto';
import { FUNCTIONS } from '../core/expr.ts';
import type { Role } from './session.ts';

/** Areas of knowledge. Each quantity, tool and event belongs to exactly one, or is common. */
export type Area = 'command' | 'flight' | 'orbit' | 'systems' | 'care';
const HOLDS: Record<Role, Area[]> = {
  director: ['command'],
  pilot: ['flight'],
  navigator: ['orbit'],
  engineer: ['systems'],
  scientist: ['care'],
  observer: [],
};
/** Who takes over an area when its usual holder is not in the team, first present role wins. */
const STANDINS: Record<Area, Role[]> = {
  command: ['director', 'pilot', 'navigator', 'engineer', 'scientist'],
  flight: ['pilot', 'director', 'navigator', 'engineer', 'scientist'],
  orbit: ['navigator', 'pilot', 'scientist', 'director', 'engineer'],
  systems: ['engineer', 'scientist', 'pilot', 'director', 'navigator'],
  care: ['scientist', 'engineer', 'navigator', 'pilot', 'director'],
};
const list = (s: string): string[] => s.split(' ');
/** Telemetry variables by area; anything missing here is common to all. */
export const VARIABLES: Record<Area, string[]> = {
  command: [],
  flight: list(
    'altitude agl surface_speed vertical_speed course horizontal_speed flight_path_angle pitch heading q mach angle_of_attack g_force throttle stop_agl pointing_error turn_rate sun_angle gravity target_distance target_speed target_closing port_forward port_right port_up rel_forward rel_right rel_up',
  ),
  orbit: list('apoapsis periapsis eta_apoapsis eta_periapsis period eccentricity inclination orbital_speed node_eta'),
  systems: list('mass thrust max_thrust twr stage stages_left flameout methalox mono charge ablator temperature pressure faults'),
  care: list('supplies crew_dose flare'),
};
const OWNER = new Map(Object.entries(VARIABLES).flatMap(([a, l]) => l.map((n) => [n, a as Area])));
/** Parts of get_status and of the short reports after advance. */
const FIELDS: Record<string, Area> = {
  position: 'flight',
  altitude_km: 'flight',
  surface_speed: 'flight',
  vertical_speed: 'flight',
  speed: 'flight',
  attitude: 'flight',
  air: 'flight',
  target: 'flight',
  impact: 'orbit',
  throttle: 'flight',
  autopilot: 'flight',
  program: 'flight',
  program_phase: 'flight',
  orbit: 'orbit',
  periapsis_km: 'orbit',
  apoapsis_km: 'orbit',
  nodes: 'orbit',
  signal_delay: 'orbit',
  propulsion: 'systems',
  next_stage: 'systems',
  stages_left: 'systems',
  stage: 'systems',
  dv_total_vac: 'systems',
  resources: 'systems',
  power: 'systems',
  faults: 'systems',
  condition: 'systems',
  repair_kits: 'systems',
  alert: 'systems',
  crew: 'care',
  supplies_days: 'care',
  days_without_food: 'care',
  radiation: 'care',
  biome: 'care',
  eccentricity: 'orbit',
  inclination: 'orbit',
  period: 'orbit',
  periapsis_ut: 'orbit',
  speed_at_periapsis: 'orbit',
  excess_speed: 'orbit',
  trajectory: 'orbit',
  'set_target.distance': 'flight',
  mono: 'systems',
  from_left: 'systems',
  to_now: 'systems',
  dv_warning: 'systems',
  dv_available: 'systems',
  mass: 'systems',
  budget: 'systems',
  budget_left: 'systems',
  scenario: 'command',
  data: 'orbit',
  hints: 'command',
  launch_mass_limit: 'systems',
};
/** Tools that only inform, by area. Tools not listed are open to every member. */
const TOOLS: Record<string, Area> = {
  get_parts: 'systems',
  get_telemetry: 'systems',
  run_test: 'systems',
  list_parts: 'systems',
  list_designs: 'systems',
  check_design: 'systems',
  get_trajectory: 'orbit',
  predict_link: 'orbit',
  predict_landing: 'orbit',
  get_body: 'orbit',
  get_environment: 'care',
  contracts: 'command',
  research: 'command',
};
const EVENTS: [RegExp, Area][] = [
  [/^(anomaly|deviation|power_out|power_back|repaired|part_destroyed|parachute|fuel|staging|test)/, 'systems'],
  [/^(orbit|soi_change|node|atmosphere|signal|command)/, 'orbit'],
  [/^(supplies|radiation|flare|crew|science|recovered)/, 'care'],
  [/^(program|autopilot|landed|splashdown|liftoff|docked|undocked|separated)/, 'flight'],
];

const areaOf = (event: string): Area | undefined => EVENTS.find(([r]) => r.test(event))?.[1];
/** The type in an event line, which may name its vessel first: "[12.0] type: ..." or "[12.0] vessel type: ...". */
const typeOf = (line: string): string => {
  const [a = '', b = ''] = /^\S+ ([^:]*):/.exec(line)?.[1].split(' ').slice(-2).reverse() ?? [];
  return a || b;
};
/** A team whose members each see part of the picture. */
export class Division {
  /** Token to role; the referee sees everything and cannot act. */
  readonly tokens: Map<string, Role | 'referee'>;
  readonly roles: Role[];
  /** One agent may take the roles in turn. */ readonly switching: boolean;
  /** A copy for rehearsals: the same views, but no say over the clock. */ private passive = false;
  private areas = new Map<Role, Set<Area>>();
  /** Until when each member has agreed; 0 stands for one advance. */ private ready = new Map<Role, number>();
  /** Calls made by others since each member was last heard. */ private silent = new Map<Role, number>();
  constructor(roles: Role[], switching = false) {
    this.roles = [...new Set(roles)].filter((r) => r !== 'observer');
    this.switching = switching;
    this.tokens = new Map([
      ...this.roles.map((r) => [randomBytes(12).toString('hex'), r] as const),
      [randomBytes(12).toString('hex'), 'referee'],
    ]);
    for (const r of this.roles) this.areas.set(r, new Set());
    for (const a of Object.keys(STANDINS) as Area[]) {
      const holder = STANDINS[a].find((r) => this.roles.includes(r));
      if (holder) this.areas.get(holder)!.add(a);
    }
  }
  aside(): Division {
    const d = new Division(this.roles, this.switching);
    d.passive = true;
    return d;
  }
  token(role: Role | 'referee'): string {
    return [...this.tokens].find(([, r]) => r === role)![0];
  }
  holds(role: Role, a: Area): boolean {
    return this.areas.get(role)?.has(a) ?? false;
  }
  /** The member who has what this one is asking for. */
  holder(a: Area): Role {
    return this.roles.find((r) => this.holds(r, a))!;
  }
  duties(role: Role): Area[] {
    return [...(this.areas.get(role) ?? [])];
  }
  /** Why a role may not use a tool, or null. */
  refuses(role: Role, tool: string, roles?: Role[]): string | null {
    const need = TOOLS[tool];
    if (need && !this.holds(role, need)) return `${tool} belongs to the ${this.holder(need)}. Ask with post_message.`;
    if (need || !roles) return null;
    // The director's general rights do not apply here; only what nobody else may do is left to command.
    const others = roles.filter((r) => r !== 'director'),
      may = others.length ? others.some((r) => HOLDS[r].some((a) => this.holds(role, a))) : this.holds(role, 'command');
    return may
      ? null
      : `${tool} is done by the ${others.length ? this.holder(HOLDS[others[0]][0]) : this.holder('command')}. Ask with post_message.`;
  }
  /** Variables among these that belong to somebody else, with their holder. */
  foreign(role: Role, names: string[]): { name: string; holder: Role }[] {
    return names.flatMap((name) => {
      const a = OWNER.get(name);
      return a && !this.holds(role, a) ? [{ name, holder: this.holder(a) }] : [];
    });
  }
  /** Why a call may not use the quantities it names, or null. Programs may use any: the vessel's computer reads them, nobody is told. */
  foreignIn(role: Role, tool: string, args: unknown): string | null {
    const a = (args ?? {}) as Record<string, unknown>;
    if (tool === 'view_image') {
      const need = a.view === 'vessel' ? 'systems' : 'orbit';
      return this.holds(role, need) ? null : `That picture belongs to the ${this.holder(need)}. Ask with post_message.`;
    }
    const text =
        tool === 'evaluate' ? a.expression : tool === 'advance' ? [a.until, ...(Array.isArray(a.fields) ? a.fields : [])].join(' ') : '',
      names = String(text ?? '').match(/[A-Za-z_]\w*/g) ?? [],
      theirs = this.foreign(role, names);
    if (theirs.length)
      return `${theirs.map((x) => `${x.name} belongs to the ${x.holder}`).join('; ')}. Ask with post_message, or let an uploaded program watch it.`;
    // A program variable may hold a copy of somebody else's reading.
    const known = new Set([...OWNER.keys(), 'latitude', 'longitude', 'ut', 'met', 'landed', 'link', 'phase_time', ...FUNCTIONS]),
      unknown = names.find((n) => !known.has(n));
    return unknown ? `'${unknown}' is not a quantity you can read; program variables are not readable in a divided team.` : null;
  }
  /** Removes from a reply, at any depth, what belongs to somebody else. */
  scrub(role: Role, tool: string, x: unknown): unknown {
    if (['get_guide', 'read_messages', 'list_missions', 'go_no_go', 'ready', 'act_as'].includes(tool)) return x;
    const gone: Record<string, string[]> = {},
      walk = (y: unknown, key: string): unknown => {
        if (key === 'events' && Array.isArray(y)) return y.filter((e) => typeof e !== 'string' || this.event(role, typeOf(e)));
        const stop = key === 'reason' && typeof y === 'string' ? /^event: (\w+)/.exec(y)?.[1] : undefined;
        if (stop && !this.event(role, stop)) return `event reported to the ${this.holder(areaOf(stop)!)}`;
        if (Array.isArray(y)) return y.map((z) => walk(z, ''));
        if (typeof y !== 'object' || y === null || Buffer.isBuffer(y)) return y;
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(y)) {
          const a = FIELDS[`${tool}.${k}`] ?? FIELDS[k];
          if (!a || this.holds(role, a)) out[k] = walk(v, k);
          else if (v !== undefined && !gone[this.holder(a)]?.includes(k)) (gone[this.holder(a)] ??= []).push(k);
        }
        return out;
      },
      out = walk(x, '');
    return Object.keys(gone).length && typeof out === 'object' && out !== null && !Array.isArray(out)
      ? { ...out, held_by_others: gone }
      : out;
  }
  event(role: Role, type: string): boolean {
    const a = areaOf(type);
    return !a || this.holds(role, a);
  }
  /** Notes that a member is alive; after `patience` calls by others a silent member no longer holds up the clock. */
  heard(role: Role): void {
    if (this.passive) return;
    for (const r of this.roles) this.silent.set(r, r === role ? 0 : (this.silent.get(r) ?? 0) + 1);
  }
  markReady(role: Role, until = 0): Role[] {
    this.ready.set(role, until);
    return this.waitingFor(role);
  }
  /** Members who have not yet agreed to let time pass. */
  waitingFor(role: Role, patience = 40): Role[] {
    if (this.switching || this.passive) return [];
    return this.roles.filter((r) => r !== role && !this.ready.has(r) && (this.silent.get(r) ?? 0) < patience);
  }
  /** Members who neither agreed nor said anything for so long that nobody waits for them. */
  passedOver(role: Role): Role[] {
    if (this.switching || this.passive) return [];
    const awaited = this.waitingFor(role);
    return this.roles.filter((r) => r !== role && !this.ready.has(r) && !awaited.includes(r));
  }
  /** Uses up single agreements; an event that stops time ends all of them. */
  advanced(ut: number, event: boolean): void {
    for (const [r, until] of this.ready) if (event || until <= ut) this.ready.delete(r);
  }
}
