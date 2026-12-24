import { z } from 'zod';
import { PROVIDERS, type Usage } from '../eval/runner.ts';
import { parse, readJson } from './suite.ts';

const base = { id: z.string().regex(/^[\w.-]+$/), note: z.string().optional() },
  price = z.number('fill in the price from the provider’s current list').nonnegative(),
  rates = { input: price, cachedInput: price, cacheWrite: price, output: price },
  /** Dollars per million tokens; `long` replaces them for requests whose whole input exceeds `over` tokens. */
  prices = z.strictObject({ ...rates, long: z.strictObject({ over: z.int().positive(), ...rates }).optional() }),
  /** The most one episode can cost; reserved before it starts. 0 for agents that cost nothing. */
  dollarsPerEpisode = z.number().nonnegative();
const RESERVED = [
  'model',
  'messages',
  'input',
  'instructions',
  'store',
  'include',
  'previous_response_id',
  'background',
  'service_tier',
  'system',
  'tools',
  'max_tokens',
  'max_completion_tokens',
  'max_output_tokens',
  'stream',
  'n',
];
const participant = z.discriminatedUnion('kind', [
  z.strictObject({
    ...base,
    kind: z.literal('api'),
    provider: z.enum(PROVIDERS),
    model: z.string().min(1),
    baseUrl: z.url().optional(),
    maxTokens: z.int().positive().default(16000),
    contextChars: z.int().positive().default(600_000),
    /** Name of the output limit in the Chat Completions format. */ outputField: z.enum(['max_completion_tokens', 'max_tokens']).optional(),
    /** Further request fields such as reasoning effort. */
    body: z
      .record(z.string(), z.unknown())
      .refine((b) => !RESERVED.some((k) => k in b), `must not set ${RESERVED.join(', ')}`)
      .optional(),
    /** Environment variable holding the key; null for servers without one. */
    keyVariable: z.string().regex(/^\w+$/).nullable().default('FARPOINT_API_KEY'),
    prices,
  }),
  z.strictObject({
    ...base,
    kind: z.literal('command'),
    /** Program and arguments, started without a shell. */ command: z.array(z.string()).min(1),
    /** Secret variables the program may see; all others with keys are removed. */ env: z.array(z.string()).default([]),
    prices: prices.optional(),
    dollarsPerEpisode,
  }),
  z.strictObject({ ...base, kind: z.literal('external'), dollarsPerEpisode }),
]);
export type Participant = z.infer<typeof participant>;
export type Api = Extract<Participant, { kind: 'api' }>;
export type Command = Extract<Participant, { kind: 'command' }>;
export type Prices = z.infer<typeof prices>;

export function parseParticipant(x: unknown, what = 'participant'): Participant {
  const p = parse(participant, x, what);
  if (p.kind === 'api' && p.baseUrl && new URL(p.baseUrl).username) throw new Error(`${what}: baseUrl must not contain a password or key.`);
  return p.kind === 'api' && p.provider === 'openai-chat' ? { ...p, outputField: p.outputField ?? 'max_completion_tokens' } : p;
}
export const loadParticipant = (file: string): Participant => parseParticipant(readJson(file), file);

export const PROVIDER_KEYS = { anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY', 'openai-chat': 'OPENAI_API_KEY' };
/** Name of the variable the key is taken from, or null if none is needed. Provider defaults need permission. */
export function keySource(p: Api, allowDefault: boolean, env = process.env): string | null {
  const own = p.keyVariable;
  if (own === null) return null;
  const shared = Object.values(PROVIDER_KEYS).includes(own);
  if (env[own] && (!shared || allowDefault)) return own;
  const usual = PROVIDER_KEYS[p.provider];
  if (allowDefault && env[usual]) return usual;
  throw new Error(
    shared && !allowDefault
      ? `${p.id}: ${own} is used only with --allow-default-key.`
      : `${p.id}: no key. Set ${own}${allowDefault ? '' : `, or allow ${usual} with --allow-default-key`}.`,
  );
}
/** Names of variables that may hold a secret. */
export const secretNames = (env = process.env): string[] =>
  Object.keys(env).filter((k) => /(^|_)(API_?KEY|KEY|TOKEN|SECRET|PASSWORD|CREDENTIALS?)($|_)/i.test(k));
/** Replaces secrets in text that is about to be stored or shown. */
export const redactor = (secrets: Record<string, string | undefined>): ((s: string) => string) => {
  const l = Object.entries(secrets).filter((e): e is [string, string] => (e[1]?.length ?? 0) >= 6);
  return (s) => l.reduce((t, [name, v]) => t.replaceAll(v, `[${name}]`), s);
};

const ratesFor = (p: Prices, input: number): Omit<Prices, 'long'> => (p.long && input > p.long.over ? p.long : p);
/** Cost of one request. */
export const cost = (all: Prices, u: Usage): number => {
  const p = ratesFor(all, u.input + u.cached + u.cacheWrite);
  return (u.input * p.input + u.cached * p.cachedInput + u.cacheWrite * p.cacheWrite + u.output * p.output) / 1e6;
};
/** Cost if none of the input were cheap and the reply were as long as allowed. */
export const worstCost = (all: Prices, w: { input: number; output: number }): number => {
  const p = ratesFor(all, w.input);
  return (w.input * Math.max(p.input, p.cachedInput, p.cacheWrite) + w.output * p.output) / 1e6;
};
