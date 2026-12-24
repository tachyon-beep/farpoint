import type { Realism } from '../core/environment.ts';
import type { Sim } from '../core/sim.ts';
export type Assist = 'manual' | 'standard' | 'full';
/** Identity of a generated scenario. */
export interface ScenarioState {
  family: string;
  level: number;
  world: World;
  /** Reference solution's result, and the result that earns 100. */ witness: number;
  bound: number;
}
export type World = 'standard' | 'shifted';
export interface MissionState {
  scenario?: ScenarioState;
  /** Directives issued so far, with their time and text. */ issued?: { id: string; ut: number; text: string }[];
  /** Set in rehearsals, where directives must not appear. */ sealed?: boolean;
  /** Achieved quantity once the deadline has passed. */ result?: number;
  /** Launch pad closed until this time. */ padClosed?: number;
  id: string;
  assist: Assist;
  seed: number;
  budget: number;
  deadline: number;
  /** Objectives that can no longer be met, with the reason. */ out?: Record<string, string>;
  /** Objective id to completion time. */ done: Record<string, number>;
  failed: string | null;
  finished: boolean;
  vars: Record<string, number>;
  watchedEvents: number;
}
export interface Objective {
  id: string;
  text: string;
  points: number;
  /** Returns true once satisfied; completion is permanent. */ check: (s: Sim) => boolean;
  /** Needs every crew member alive. */ allAlive?: boolean;
  /** Needs this vessel, given by its original id, to exist. */ target?: string;
  /** Reason why the objective is out of reach, if it is. */ lost?: (s: Sim) => string | null;
}
/** A requirement that changes during the mission. */
export interface Directive {
  id: string;
  text: string | ((s: Sim) => string);
  when: (s: Sim) => boolean;
  /** Funds or time withdrawn (added when negative), as a fraction of what the reference solution needs. */ funds?: number;
  time?: number;
  apply?: (s: Sim) => void;
}
/** The quantity a generated scenario is scored on. */
export interface Measure {
  label: string;
  unit: string;
  value: (s: Sim) => number;
  /** The bound is no natural maximum: score by ratio, not by difference. */ ratio?: boolean;
}
export interface Mission {
  measure?: Measure;
  directives?: Directive[];
  /** Funds and seconds one unit of a directive's fraction stands for. */ need?: { funds: number; time: number };
  /** Heaviest vehicle allowed on the pad, kg. */ massLimit?: number;
  /** Nothing can be launched. */ grounded?: boolean;
  id: string;
  title: string;
  tier: number;
  brief: string;
  hints: string[];
  /** Launch budget in funds. */ budget: number;
  /** Time limit, s. */ deadline: number;
  /** Suggested minimum crew aboard. */ crewed: boolean;
  setup?: (s: Sim) => void;
  objectives: Objective[];
  /** Par values for the efficiency score. */ par: { cost: number; time: number };
  team?: boolean;
  /** Hazards this mission always has. */ realism?: Partial<Realism>;
  campaign?: boolean;
}
