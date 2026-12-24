import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { type RealismName, type Role, Session } from '../server/session.ts';
import { ToolError } from '../server/tools/index.ts';

const instance = z.strictObject({
  /** Scenario family or fixed mission. */ mission: z.string().min(1),
  level: z.int().min(1).max(5).optional(),
  seed: z.int(),
  assist: z.enum(['manual', 'standard', 'full']),
  realism: z.enum(['classic', 'realistic', 'expert']),
  world: z.enum(['standard', 'shifted']),
  purpose: z.enum(['development', 'held-out']),
  /** One agent who sees everything, a team with divided knowledge, or one agent who takes the divided roles in turn. */
  arrangement: z.enum(['solo', 'divided', 'switching']).default('solo'),
  team: z.array(z.enum(['director', 'pilot', 'navigator', 'engineer', 'scientist'])).optional(),
});
const suite = z.strictObject({
  name: z.string().regex(/^[\w.-]+$/),
  about: z.string(),
  /** Times each participant plays every instance. */ repeats: z.int().min(1).default(1),
  /** The same for every participant, for a whole team together. */
  limits: z.strictObject({
    /** Model replies. */ turns: z.int().positive(),
    toolCalls: z.int().positive(),
    /** Input, cached or not, and output. */ tokens: z.int().positive(),
    dollars: z.number().positive(),
    minutes: z.number().positive(),
  }),
  instances: z.array(instance).min(1),
});
export type Instance = z.infer<typeof instance>;
export type Suite = z.infer<typeof suite>;
export type Limits = Suite['limits'];

/** Identity of a scenario; arrangements of one scenario share it and are compared in pairs. */
export const scenarioOf = (i: Instance): string =>
  [i.mission, i.level && `l${i.level}`, `s${i.seed}`, i.world === 'shifted' && 'shifted'].filter(Boolean).join('-');
export const episodeOf = (i: Instance): string => scenarioOf(i) + (i.arrangement === 'solo' ? '' : `-${i.arrangement}`);
const { stringify } = JSON;

/** Reads a definition, listing every mistake with its place. */
export function parse<T extends z.ZodType>(schema: T, x: unknown, what: string): z.infer<T> {
  const r = schema.safeParse(x);
  if (r.success) return r.data;
  throw new Error(`${what}:\n- ${r.error.issues.map((i) => `${i.path.join('.') || 'file'}: ${i.message}`).join('\n- ')}`);
}
export function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`${file}: ${(e as Error).message}`);
  }
}
export function parseSuite(x: unknown, what = 'suite'): Suite {
  const s = parse(suite, x, what),
    seen = new Map<number, number>();
  s.instances.forEach((a, n) => {
    if (a.arrangement !== 'solo' && (a.team?.length ?? 0) < 2)
      throw new Error(`${what}: instance ${n + 1} is ${a.arrangement} and needs a team of at least two roles.`);
    if (a.arrangement === 'solo' && a.team) throw new Error(`${what}: instance ${n + 1} is solo and takes no team.`);
    if (a.team && new Set(a.team).size < a.team.length) throw new Error(`${what}: instance ${n + 1} names a role twice.`);
    const k = seen.get(a.seed);
    if (k === undefined) {
      seen.set(a.seed, n);
      return;
    }
    const b = s.instances[k],
      bare = (i: Instance): string => stringify({ ...i, arrangement: '', team: '' });
    if (bare(a) !== bare(b) || s.instances.some((c, m) => m < n && c.seed === a.seed && c.arrangement === a.arrangement))
      throw new Error(
        `${what}: seed ${a.seed} is used by instance ${k + 1} (${episodeOf(b)}) and instance ${n + 1} (${episodeOf(a)}). Every instance needs its own seed.`,
      );
  });
  return s;
}
export const loadSuite = (file: string): Suite => parseSuite(readJson(file), file);

/** Starts an instance; `logDir` null keeps no log. */
export function open(i: Instance, logDir: string | null): Session {
  const s = new Session({
    mission: i.mission,
    level: i.level,
    seed: i.seed,
    assist: i.assist,
    realism: i.realism as RealismName,
    world: i.world,
    logDir,
    ...(i.arrangement === 'solo' ? {} : { divided: { roles: i.team as Role[], switching: i.arrangement === 'switching' } }),
  });
  s.locked = true;
  return s;
}
/** Null when the scenario is offered, otherwise the reason. */
export function refusal(i: Instance): string | null {
  try {
    open(i, null);
    return null;
  } catch (e) {
    if (e instanceof ToolError) return e.message;
    throw e;
  }
}
/** A seed outside `used` for which this scenario is offered, looking upwards from the highest one. */
export function replacement(i: Instance, used: Set<number>): number | null {
  for (let seed = Math.max(...used) + 1, n = 0; n < 25; seed++, n++) if (refusal({ ...i, seed }) === null) return seed;
  return null;
}
