import type { V3, Quat } from './vec.ts';
import type { System } from './bodies.ts';
import type { Resource } from './parts.ts';
import type { Realism, Flare } from './environment.ts';
import type { Fault } from './hazards.ts';
import type { Ailment, Cause } from './faults.ts';
import type { Campaign } from '../missions/campaign.ts';
import type { Program } from './program.ts';
import type { MissionState } from '../missions/types.ts';

export interface ScienceData {
  subject: string;
  title: string;
  value: number;
  exp: string;
}

export interface VPart {
  id: string;
  def: string;
  /** Fixes this part's luck: mission, launch, type and order, never the name. */ key?: string;
  parent: string | null;
  /** Vessel this part was supplied with, for mission bookkeeping. */ tag?: string;
  at: 'root' | 'top' | 'bottom' | 'side';
  /** Centre in the vessel frame; +Z is the nose. */ pos: V3;
  /** Azimuth of a side-mounted part, radians. */ az: number;
  /** Axis direction along vessel Z; -1 after docking nose to nose. */ dir: 1 | -1;
  res: Partial<Record<Resource, number>>;
  cap: Partial<Record<Resource, number>>;
  temp: number;
  /** Engine or generator running. */ on: boolean;
  /** 0 stowed, 1 deployed (parachute: semi-open), 2 parachute fully open, 3 parachute cut. */ dep: number;
  /** Thrust limit; for a fully open parachute, how far the canopy has filled. */ limit: number;
  crew: string[];
  data: ScienceData[];
  used: boolean;
  /** Present on the surviving port of a docked pair. */
  dock?: { other: string };
  /** Vessel this part belongs to and its id there, whatever it is docked to. */
  own?: string;
  was?: string;
  /** Port will not capture before this time. */ cool?: number;
  /** Failure already decided but not yet shown; never reported to callers. */ fate?: { fault: Fault | Cause; ut?: number; burn?: number };
  /** Failure everyone may know. A cause appears here only in the indicated copy of a vessel, once confirmed. */ fault?: Fault | Cause;
  /** Hidden fault of expert realism. */ ail?: Ailment;
  /** Repair kits left in a crewed part, where that is not the usual number. */ kits?: number;
  /** Leak already announced. */ told?: boolean;
  /** Remote resets attempted. */ tries?: number;
  /** Seconds burned, ignitions used, whether lit, and thrust scatter. */ burn?: number;
  starts?: number;
  lit?: boolean;
  gain?: number;
}

/** `strict` applies ignition and throttle limits. */
export interface Craft {
  strict?: boolean;
  parts: VPart[];
  stages: string[][];
  fuelLines: [string, string][];
  /** Bumped when parts change. */ rev: number;
}

export interface Attitude {
  mode: string;
  pitch?: number;
  heading?: number;
  vec?: V3;
}
export interface Node {
  id: number;
  ut: number;
  prograde: number;
  normal: number;
  radial: number;
}

export interface Autopilot {
  kind: 'node' | 'ascent' | 'land' | 'rendezvous' | 'dock' | 'match';
  phase: string;
  data: Record<string, number>;
  vec?: V3;
  note?: string;
  autoStage: boolean;
}

/** What a docked vessel gets back when it leaves. Part references are 'vessel|part'. */
export interface Member {
  name: string;
  launched: number | null;
  visited: string[];
  stages: string[][];
  fuelLines: [string, string][];
}

export interface Vessel extends Craft {
  /** Every vessel in this docked assembly, by its own id. */ members?: Record<string, Member>;
  id: string;
  name: string;
  kind: 'craft' | 'debris' | 'rock';
  body: string;
  r: V3;
  v: V3;
  q: Quat;
  w: V3;
  /** Resting on the surface: body-fixed direction, radius and attitude. */
  ground: { dir: V3; rad: number; q: Quat; splash: boolean; tipped: boolean } | null;
  throttle: number;
  att: Attitude | null;
  settled: boolean;
  /** Crewed vessel without electric charge, already reported. */ flat?: boolean;
  rcs: boolean;
  /** Remaining RCS translation, vessel frame, m/s. */ push: V3 | null;
  target: { kind: 'vessel' | 'body'; id: string; port?: string } | null;
  nodes: Node[];
  ap: Autopilot | null;
  prog: { src: Program; phase: number; tPhase: number; fired: number[]; vars: Record<string, number>; done: boolean } | null;
  launched: number | null;
  stageNo: number;
  launchMass: number;
  cost: number;
  link: { ok: boolean; via: string; rate: number };
  dead: boolean;
  drive: { lat: number; lon: number; speed: number } | null;
  stats: { dv: number; maxQ: number; maxG: number; maxAlt: number; maxTemp: number };
  visited: string[];
  /** Load felt now, g. */
  g?: number;
  /** Accumulated g strain and the end of any crew blackout. */ strain?: number;
  blackout?: number;
}

export interface SimEvent {
  ut: number;
  vessel?: string;
  type: string;
  msg: string;
  critical?: boolean;
}
export interface CrewMember {
  name: string;
  /** Placed by the scenario, not flown by the caller: losses show in the result instead of a penalty. */ guest?: boolean;
  status: 'aboard' | 'available' | 'lost' | 'recovered';
  vessel?: string;
  /** Places reached since leaving home, with the time last there. */ been?: Record<string, number>;
  role: Role;
  /** Radiation dose; seconds without supplies. */ dose?: number;
  hungry?: number;
}
export type Role = 'pilot' | 'engineer' | 'scientist';
/** A command on its way to a distant vessel. */
export interface Uplink {
  at: number;
  tool: string;
  args: Record<string, unknown>;
  vessel: string;
}

export interface Universe {
  ut: number;
  sys: System;
  vessels: Vessel[];
  events: SimEvent[];
  nextId: number;
  nextDebris: number;
  crew: Record<string, CrewMember>;
  science: { total: number; subjects: Record<string, number>; log: { ut: number; title: string; value: number; how: string }[] };
  spent: number;
  recovered: number;
  /** Highest spending outstanding at any time. */
  peak: number;
  propellant: number;
  launches: number;
  /** Time of the last slow update, and powered time since. */
  clock: { slow: number; since: number };
  flags: Record<string, number>;
  mission: MissionState;
  realism: Realism;
  /** Flares set by the mission. */ flares: Flare[];
  uplink: Uplink[];
  campaign?: Campaign;
  recoveries: {
    ut: number;
    vessel: string;
    crew: string[];
    visited: string[];
    launched: number;
    been: Record<string, Record<string, number>>;
    /** Health of each person on return: 1 is unharmed, 0.5 or less near death. */ health: Record<string, number>;
  }[];
}
