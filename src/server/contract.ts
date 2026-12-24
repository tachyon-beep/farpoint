/** JSON served to the browser viewer. */
import type { V3, Quat } from '../core/vec.ts';
import type { Body } from '../core/bodies.ts';
import type { Frame } from '../core/sim.ts';
import type { SimEvent, Node } from '../core/types.ts';

/** GET /api/system. Changes only when `session` in StateView changes. */
export interface SystemView {
  session: number;
  ut: number;
  star: string;
  home: string;
  order: string[];
  bodies: Record<string, Omit<Body, 'soi'> & { soi: number | null }>;
}

export interface PartView {
  id: string;
  def: string;
  cat: string;
  pos: V3;
  dir: 1 | -1;
  az: number;
  d: number;
  h: number;
  /** 0 pointed, 1 flat top. */ blunt: number;
  radial: boolean;
  on: boolean;
  dep: number;
  /** Temperature as a fraction of the limit. */ heat: number;
  /** Known malfunction, if any. */ fault: string | null;
}
/** One coasting arc: state r, v relative to `body` at time t, valid until end (null when open ended). */
export interface PatchView {
  body: string;
  t: number;
  end: number | null;
  reason: string;
  r: V3;
  v: V3;
}
export interface VesselView {
  id: string;
  name: string;
  kind: 'craft' | 'debris' | 'rock';
  body: string;
  r: V3;
  v: V3;
  q: Quat;
  com: V3;
  ground: boolean;
  situation: string;
  throttle: number;
  attitude: string;
  autopilot: string | null;
  rcs: boolean;
  /** Changes when parts change. */ rev: number;
  parts: PartView[];
  stages: string[][];
  crew: string[];
  crewState: { name: string; role: string; /** 4 ill, 8 fatal. */ dose: number; hungryDays: number }[];
  link: { ok: boolean; via: string };
  nodes: (Node & { dv: number })[];
  patches: PatchView[];
  target: string | null;
  resources: Record<string, { amount: number; capacity: number }>;
  /** Numeric telemetry in SI units and degrees; null when undefined. */ telemetry: Record<string, number | null>;
}
/** GET /api/state */
export interface StateView {
  session: number;
  ut: number;
  vessels: VesselView[];
  events: SimEvent[];
  mission: {
    id: string;
    title: string;
    assist: string;
    finished: boolean;
    score: number;
    maxScore: number;
    objectives: { id: string; text: string; points: number; done: boolean }[];
    /** Generated scenarios only. */ scenario: {
      level: number;
      world: string;
      seed: number;
      label: string;
      unit: string;
      value: number;
      /** Values that earn 60 and 100 points. */ witness: number;
      bound: number;
      /** How points grow between the two marks. */ scale: string;
      /** Points for the value alone, before crew losses. */ points: number;
      /** Directives issued so far. */ directives: { ut: number; text: string }[];
    } | null;
  } | null;
  realism: string;
  environment: {
    flare: { level: number; until: number } | null;
    expected: { level: number; start: number; end: number }[];
    /** Wind at the launch site by altitude, m/s; empty when calm. */ wind: { altitude: number; speed: number; from: number }[];
  };
  campaign: {
    funds: number;
    reputation: number;
    science: number;
    tech: string[];
    contracts: { id: number; title: string; brief: string; state: string; reward: number; deadline: number | null; note: string }[];
  } | null;
  messages: { ut: number; from: string; role: string; text: string }[];
  /** Index one past the newest frame. */ frameEnd: number;
  /** What the instruments do not tell; only for a referee. */ referee?: TruthView[];
  /** Members of a divided team; only for a referee. */ team?: {
    /** One agent takes the roles in turn, so nobody waits. */ switching: boolean;
    members: {
      role: string;
      holds: string[];
      /** `silent` members no longer hold up the clock. */ state: 'ready' | 'waiting' | 'silent';
      calls: number;
    }[];
  };
}
export interface TruthView {
  vessel: string;
  faults: {
    part: string;
    cause: string;
    /** Null when the moment is not recorded. */ since: number | null;
    /** Its symptoms have been announced. */ told: boolean;
    /** The crew knows it by name. */ found: boolean;
  }[];
  resources: Record<string, number>;
  /** Methalox by tank, kg: what the gauge shows and what is there. */ tanks: { part: string; gauge: number; actual: number }[];
  q: Quat;
}
/** GET /api/telemetry?vessel=ID: recorded instrument channels, oldest first, ending with the present. */
export interface TelemetryView {
  vessel: string;
  /** Without contact only a referee gets readings. */ contact: boolean;
  /** As in get_telemetry: `name` or `name:part`. */ channels: string[];
  /** Time, then one value per channel. */ rows: (number | null)[][];
}
/** GET /api/frames?since=N (at most 3000 per reply). `first` is the index of frames[0]. */
export interface FramesView {
  first: number;
  next: number;
  frames: Frame[];
}
/** POST /api/tool with { name, args }. Same tools as MCP. */
export interface ToolReply {
  ok: boolean;
  text: string;
  data?: unknown;
}

/** A finished flight, for showing without a server. */
export interface Recording {
  /** Who flew. */ by: string;
  /** Points worth seeing, in order. */ moments: { ut: number; vessel: string; text: string }[];
  system: SystemView;
  /** Every distinct look of a vessel; steps refer to them by index. */ vessels: VesselView[];
  /** The state at the start and after each call. */ steps: (Omit<StateView, 'vessels'> & { vessels: number[] })[];
  frames: Frame[];
}
