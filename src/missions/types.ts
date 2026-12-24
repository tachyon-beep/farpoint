import type { Realism } from '../core/environment.ts';
import type { Sim } from '../core/sim.ts';
export type Assist = 'manual' | 'standard' | 'full';
export interface MissionState {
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
export interface Mission {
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
