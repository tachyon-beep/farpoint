import type { Realism } from '../core/environment.ts';
import type { Pilot } from '../eval/pilot.ts';
import type { Directive, Measure, Objective, World } from '../missions/types.ts';
import type { Sim } from '../core/sim.ts';
import type { Universe } from '../core/types.ts';

/** Funds and time allowed, relative to what the reference solution needs. */
export const SLACK = [2, 1.6, 1.35, 1.2, 1.1];

export interface Identity {
  family: string;
  level: number;
  seed: number;
  world: World;
  realism: 'classic' | 'realistic' | 'expert';
}
/** What a family needs to lay out one instance; everything random comes from `rnd`. */
export interface Context extends Identity {
  /** Fixed number in 0..1 for a purpose. */ rnd: (key: string) => number;
  /** Fixed whole number from a to b. */ pick: (key: string, a: number, b: number) => number;
}
export interface Blueprint {
  brief: string;
  hints: string[];
  crewed: boolean;
  realism?: Partial<Realism>;
  massLimit?: number;
  /** Nothing can be launched. */ grounded?: boolean;
  setup?: (s: Sim) => void;
  measure: Measure;
  /** Result that earns 100, given the reference result. */ bound: (witness: number) => number;
  directives: Directive[];
  /** Milestones shown to the caller; they carry no points. */ steps: Pick<Objective, 'id' | 'text' | 'check'>[];
}
export interface Family {
  id: string;
  title: string;
  purpose: string;
  make: (c: Context) => Blueprint;
  /** Plain scripted solution at full assist, seeing tool replies only. */ witness: (p: Pilot, c: Context) => void;
}

/** Each person's first return to Tellus. Flying somebody again is no further rescue. */
export function firstReturns(u: Universe): { name: string; health: number; ut: number }[] {
  const seen = new Set<string>();
  return u.recoveries.flatMap((r) =>
    Object.entries(r.health).flatMap(([name, health]) => {
      if (seen.has(name)) return [];
      seen.add(name);
      return [{ name, health, ut: r.ut }];
    }),
  );
}
