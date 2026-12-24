import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { Division } from './division.ts';
import { newUniverse, Sim } from '../core/sim.ts';
import type { Design } from '../core/design.ts';
import type { Universe } from '../core/types.ts';
import type { Assist } from '../missions/types.ts';
import { missionById } from '../missions/library.ts';
import { FAMILIES, prepare, type Limits, ScenarioError } from '../scenarios/engine.ts';
import type { World } from '../missions/types.ts';
import { type Report, report, track } from '../missions/score.ts';
import { lint } from '../core/program.ts';
import { blind, CLASSIC, EXPERT, REALISTIC } from '../core/environment.ts';
import { checkCommand, delayTo, TOOLS, ToolError } from './tools/index.ts';

export const ROLES = ['director', 'pilot', 'navigator', 'engineer', 'scientist', 'observer'] as const;
export type Role = (typeof ROLES)[number];
export interface Client {
  name: string;
  role: Role;
  calls: number;
  errors: number;
  /** Messages already read. */ seen: number;
  online: boolean;
}
export interface Result {
  ok: boolean;
  text: string;
  data?: unknown;
  /** PNG picture. */ image?: Buffer;
}
export interface Poll {
  question: string;
  by: string;
  open: boolean;
  votes: Record<string, { vote: 'go' | 'no-go'; reason?: string }>;
}
/** Tools whose effect must travel to the vessel by radio. */
const BY_RADIO = new Set([
  'set_controls',
  'stage',
  'part_action',
  'translate',
  'upload_program',
  'execute_node',
  'autopilot',
  'science',
  'drive',
  'transfer_resource',
  'remove_nodes',
]);
/** Raised whenever the same calls no longer lead to the same state. */
export const LOG_VERSION = 2;
export interface LogLine {
  n: number;
  tool: string;
  args: unknown;
  from: string;
  role: Role;
  ok: boolean;
  ut: number;
  hash: string;
  error?: string;
}

export type RealismName = 'classic' | 'realistic' | 'expert';
const WORLDS = { classic: CLASSIC, realistic: REALISTIC, expert: EXPERT };
const RANK = { manual: 0, standard: 1, full: 2 } as const;
/** Trims numbers to six significant digits so replies stay short; times keep their decimals. */
const tidy = (_: string, v: unknown): unknown =>
  typeof v === 'number'
    ? Number.isFinite(v)
      ? Math.abs(v) < 1e-9
        ? 0
        : Math.abs(v) >= 1e5
          ? Math.round(v * 10) / 10
          : +v.toPrecision(6)
      : null
    : v;

/** One-line argument summary for error messages. */
function signature(input: z.ZodObject): string {
  const j = z.toJSONSchema(input) as { properties?: Record<string, any>; required?: string[] };
  const type = (p: any): string =>
    p.enum
      ? p.enum.join('|')
      : p.anyOf
        ? p.anyOf.map(type).join(' or ')
        : `${p.type}${p.minimum > -1e9 || p.maximum < 1e9 ? ` ${p.minimum ?? ''}..${p.maximum ?? ''}` : ''}`;
  return (
    Object.entries(j.properties ?? {})
      .map(([k, p]) => `${k}${j.required?.includes(k) ? '' : '?'}: ${type(p)}`)
      .join(', ') || 'none'
  );
}

export interface SessionOptions {
  mission?: string;
  assist?: Assist;
  seed?: number;
  realism?: RealismName;
  logDir?: string | null;
  /** Generated scenarios only. */ level?: number;
  world?: World;
  /** Members see only their own part; with switching, one agent takes the roles in turn. */ divided?: {
    roles: Role[];
    switching?: boolean;
  };
  /** Used while the reference solution is flown, before the final limits exist. */ trial?: Limits;
}

/** One mission shared by every connected client. */
export class Session {
  sim: Sim;
  designs: Design[] = [];
  messages: { n: number; ut: number; from: string; role: Role; to?: string; text: string }[] = [];
  clients = new Map<string, Client>();
  checkpoints = new Map<string, string>();
  owner: Client = { name: 'local', role: 'director', calls: 0, errors: 0, seen: 0, online: true };
  calls = 0;
  errors = 0;
  toolUse: Record<string, number> = Object.create(null);
  /** Increments whenever a mission starts. */ serial = 0;
  /** Rehearsals flown in this mission. */ rehearsals = 0;
  poll: Poll | null = null;
  /** A log records what was allowed; roles need no second check. */ replaying = false;
  /** Set when members see only their own part of the picture. */ division: Division | null = null;
  private realismChoice: RealismName = 'classic';
  locked = false;
  /** Role of the caller being served. */ role: Role = 'director';
  logFile: string | null = null;
  private dir: string | null;

  constructor(opts: SessionOptions = {}) {
    this.dir = opts.logDir ?? null;
    if (opts.divided) this.division = new Division(opts.divided.roles, opts.divided.switching);
    this.sim = new Sim(newUniverse(1));
    this.start(opts.mission ?? 'sandbox', opts.assist ?? 'standard', opts.seed ?? 1, opts.realism ?? 'classic', opts);
  }

  get realism(): RealismName {
    return this.realismChoice;
  }
  start(mission: string, assist: Assist, seed: number, realism: RealismName = 'classic', more: SessionOptions = {}): void {
    const world = more.world ?? 'standard',
      level = more.level ?? 1;
    let def = missionById(mission),
      scenario;
    if (!def && FAMILIES[mission]) {
      try {
        ({ mission: def, scenario } = prepare({ family: mission, level, seed, world, realism }, more.trial));
      } catch (e) {
        throw e instanceof ScenarioError ? new ToolError(e.message) : e;
      }
    }
    if (!def) throw new ToolError(`No mission '${mission}'.`);
    if (!scenario && more.level !== undefined) throw new ToolError(`Mission '${mission}' has no levels; only generated scenarios do.`);
    this.realismChoice = realism;
    const u = newUniverse(seed, { ...WORLDS[realism], ...def.realism }, world === 'shifted');
    if (more.trial) Object.assign(u.realism, { failures: false, storms: false });
    u.mission = {
      id: mission,
      assist,
      seed,
      budget: def.budget,
      deadline: def.deadline,
      done: {},
      failed: null,
      finished: false,
      vars: {},
      watchedEvents: 0,
      ...(scenario ? { scenario } : {}),
    };
    this.sim = new Sim(u);
    def.setup?.(this.sim);
    u.events = [];
    this.wire();
    this.sim.frames = [];
    if (u.campaign) track(this.sim);
    this.calls = 0;
    this.errors = 0;
    this.toolUse = Object.create(null);
    this.serial++;
    this.checkpoints.clear();
    this.messages = [];
    this.rehearsals = 0;
    this.poll = null;
    for (const c of this.clients.values()) {
      c.calls = 0;
      c.errors = 0;
      c.seen = 0;
    }
    if (this.dir) {
      mkdirSync(this.dir, { recursive: true });
      this.logFile = join(this.dir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}-${mission}.jsonl`);
      this.write({
        header: true,
        version: LOG_VERSION,
        mission,
        assist,
        seed,
        realism,
        ...(scenario ? { level } : {}),
        world,
        ...(this.division ? { division: this.division.roles } : {}),
        designs: this.designs,
        started: new Date().toISOString(),
      });
    }
  }
  restore(json: string): void {
    this.sim = new Sim(JSON.parse(json, (k, v) => (k === 'soi' && v === null ? Infinity : v)) as Universe);
    this.wire();
    this.serial++;
  }

  /** Connects the simulator to scoring and to commands arriving by radio. */
  private wire(): void {
    this.sim.watch = (s) => track(s);
    this.sim.deliver = (q) => {
      try {
        const out = TOOLS[q.tool].run(this, q.args, this.owner);
        return { ok: true, text: typeof out === 'string' ? out : JSON.stringify(out, tidy) };
      } catch (e) {
        return { ok: false, text: (e as Error).message };
      }
    };
  }
  /** A hazard-free copy for rehearsal; nothing done to it reaches the mission. */
  rehearsalCopy(): Session {
    const s = new Session({ mission: 'sandbox', assist: this.sim.u.mission.assist }),
      u = structuredClone(this.sim.u);
    blind(u, false);
    s.realismChoice = this.realismChoice;
    s.sim = new Sim(u);
    s.wire();
    s.designs = this.designs;
    s.division = this.division?.aside() ?? null;
    return s;
  }

  report(): Report & {
    toolCalls: number;
    toolErrors: number;
    rehearsals: number;
    toolUse: Record<string, number>;
    agents: Client[];
    stateHash: string;
  } {
    return {
      ...report(this.sim),
      toolCalls: this.calls,
      toolErrors: this.errors,
      rehearsals: this.rehearsals,
      toolUse: this.toolUse,
      agents: [...this.clients.values()],
      stateHash: this.sim.hash(),
    };
  }
  private write(o: unknown): void {
    if (this.logFile) appendFileSync(this.logFile, JSON.stringify(o) + '\n');
  }

  call(name: string, args: unknown, client: Client = this.owner): Result {
    const tool = TOOLS[name];
    this.calls++;
    client.calls++;
    this.toolUse[name] = (this.toolUse[name] ?? 0) + 1;
    const file = this.logFile,
      sim = this.sim,
      mutates = !tool?.reads;
    const undo = mutates && tool ? sim.save() : null,
      before = { designs: this.designs, messages: [...this.messages] };
    let res: Result,
      ran = false;
    try {
      if (!tool) throw new ToolError(`Unknown tool '${name}'. Tools: ${Object.keys(TOOLS).join(', ')}.`);
      const div = client === this.owner ? null : this.division;
      div?.heard(client.role);
      const no = div?.refuses(client.role, name, tool.roles) ?? div?.foreignIn(client.role, name, args);
      if (no) throw new ToolError(no);
      if (!div && !this.replaying && tool.roles && !tool.roles.includes(client.role))
        throw new ToolError(
          `Your role '${client.role}' may not use ${name}. Allowed roles: ${tool.roles.join(', ')}. Ask a teammate with post_message.`,
        );
      const level = sim.u.mission.assist;
      if (tool.assist && RANK[level] < RANK[tool.assist])
        throw new ToolError(`${name} needs assist level '${tool.assist}' but this mission runs at '${level}'.`);
      if (mutates && sim.u.mission.finished && !['start_mission', 'post_message', 'check_design'].includes(name))
        throw new ToolError('The mission is finished. Start another with start_mission.');
      const parsed = (tool.input as z.ZodObject).strict().safeParse(args ?? {});
      if (!parsed.success)
        throw new ToolError(
          `Invalid arguments for ${name}: ` +
            parsed.error.issues
              .slice(0, 6)
              .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
              .join('; ') +
            `. Accepted: ${signature(tool.input)}.`,
        );
      if (div && name === 'advance') this.mayAdvance(div, client, !!parsed.data.override);
      ran = true;
      this.role = client.role;
      const acts = mutates && name !== 'advance' && !(tool.inert?.(parsed.data) ?? false);
      const told = sim.u.mission.issued?.length ?? 0;
      if (acts) sim.commit();
      const late = BY_RADIO.has(name) ? this.sendLater(name, parsed.data) : null,
        raw = late ?? tool.run(this, parsed.data, client),
        out = div ? div.scrub(client.role, name, raw) : raw;
      if (div && name === 'advance') div.advanced(this.sim.u.ut, /^event/.test((raw as { reason?: string }).reason ?? ''));
      if (acts && !this.sim.u.mission.finished) track(this.sim, true);
      if (out && typeof out === 'object' && 'png' in out) {
        const { png, ...rest } = out as { png: Buffer };
        res = { ok: true, text: JSON.stringify(rest, tidy), data: rest, image: png };
      } else res = typeof out === 'string' ? { ok: true, text: out } : { ok: true, text: JSON.stringify(out, tidy), data: out };
      // Advance reports directives among its events; other calls can trigger them too.
      const news = (this.sim.u.mission.issued ?? []).slice(told);
      if (acts && news.length && name !== 'start_mission')
        res.text += `\nNEW DIRECTIVE: ${news.map((x) => x.text).join(' ')} See get_briefing.`;
    } catch (e) {
      // Undo partial changes so a failed call never alters the simulation.
      if (undo && ran) {
        this.sim = sim;
        undo();
        Object.assign(this, before);
      }
      this.errors++;
      client.errors++;
      const known = e instanceof ToolError || (e as Error).message?.startsWith('Expression');
      res = {
        ok: false,
        text: known ? (e as Error).message : `Internal error in ${name}: ${(e as Error).message}. The simulation was left unchanged.`,
      };
      if (!known) console.error(e);
    }
    if (mutates || !res.ok) {
      const line: LogLine = {
        n: this.calls,
        tool: name,
        args: args ?? {},
        from: client.name,
        role: client.role,
        ok: res.ok,
        ut: this.sim.u.ut,
        hash: this.sim.hash(),
        ...(res.ok ? {} : { error: res.text }),
      };
      const target = this.logFile;
      if (name === 'start_mission') this.logFile = file;
      this.write(line);
      this.logFile = target;
      if (name === 'finish_mission' && res.ok) this.write({ report: this.report() });
    }
    const unread = client === this.owner ? 0 : this.messages.length - client.seen;
    if (unread > 0) res.text += `\n[${unread} unread team message${unread > 1 ? 's' : ''}: call read_messages {"since":${client.seen}}]`;
    return res;
  }

  /** Queues a command when the vessel is uncrewed and at least a second of light away. Returns null when it acts at once. */
  private sendLater(tool: string, args: Record<string, unknown>): Record<string, unknown> | null {
    const u = this.sim.u;
    if (!u.realism.comms || args.action === 'list') return null;
    const list = u.vessels.filter((v) => v.kind === 'craft'),
      v = args.vessel === undefined ? (list.length === 1 ? list[0] : undefined) : this.sim.find(String(args.vessel));
    if (!v || v.kind !== 'craft' || (tool === 'remove_nodes' && v.ap?.kind !== 'node')) return null;
    const delay = delayTo(u, v);
    if (delay < 1) return null;
    checkCommand(this, v.id);
    if (tool === 'upload_program' && args.program) {
      let p = args.program as any;
      try {
        if (typeof p === 'string') p = JSON.parse(p);
      } catch (e) {
        throw new ToolError(`The program is not valid JSON: ${(e as Error).message}`);
      }
      const errs = lint(p, v, u.mission.assist);
      if (errs.length) throw new ToolError('Program rejected:\n- ' + errs.slice(0, 12).join('\n- '));
    }
    const at = u.ut + delay;
    u.uplink.push({ at, tool, args: { ...args, vessel: v.id }, vessel: v.id });
    return {
      queued: tool,
      delay_s: delay,
      arrives_ut: at,
      note: `${v.name} is ${delay.toFixed(0)} light seconds away. The command runs on arrival; advance and read the command_received or command_failed event. For events there, upload a program in advance.`,
    };
  }

  /** Those of these quantities that a member may read. */
  common(role: Role, names: string[]): string[] {
    const theirs = this.division?.foreign(role, names).map((x) => x.name) ?? [];
    return names.filter((n) => !theirs.includes(n));
  }
  /** In a divided team time passes only by agreement, or by an order that everyone can see. */
  private mayAdvance(div: Division, client: Client, override: boolean): void {
    const late = div.waitingFor(client.role),
      note = (text: string): void =>
        void this.messages.push({ n: this.messages.length + 1, ut: this.sim.u.ut, from: client.name, role: client.role, text });
    if (!late.length) {
      const gone = div.passedOver(client.role);
      if (gone.length) note(`[order] Time passes without ${gone.join(', ')}, silent for a long while.`);
      return;
    }
    if (!override) throw new ToolError(`Not everyone is ready: waiting for ${late.join(', ')}. They call ready when time may pass.`);
    if (!div.holds(client.role, 'command'))
      throw new ToolError(`Only the ${div.holder('command')} may override. Waiting for ${late.join(', ')}.`);
    note(`[order] ${client.name} let time pass without waiting for ${late.join(', ')}.`);
  }

  join(name: string, role: Role): Client {
    // A member who reconnects continues under the same name.
    const old = this.clients.get(name);
    if (old && !old.online && old.role === role) {
      old.online = true;
      return old;
    }
    let n = name,
      i = 2;
    while (this.clients.has(n)) n = `${name}-${i++}`;
    const c: Client = { name: n, role, calls: 0, errors: 0, seen: this.messages.length, online: true };
    this.clients.set(n, c);
    return c;
  }
}
