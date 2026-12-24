import type { Universe } from '../core/types.ts';
import { missionById } from './library.ts';
import type { Mission, ScenarioState } from './types.ts';

const live = new Map<string, Mission>();
const key = (x: ScenarioState, seed: number): string => `${x.family}/${x.level}/${seed}/${x.world}`;
/** Makes a generated mission known under its identity. */
export const remember = (x: ScenarioState, seed: number, m: Mission): void => void live.set(key(x, seed), m);
/** Definition of the mission a state belongs to, fixed or generated. */
export const missionOf = (u: Universe): Mission | undefined =>
  u.mission.scenario ? live.get(key(u.mission.scenario, u.mission.seed)) : missionById(u.mission.id);
