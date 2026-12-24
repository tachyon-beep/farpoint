import { mkdirSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Assist } from '../missions/types.ts';
import { serveHttp } from '../server/http.ts';
import { type RealismName, type Role, Session } from '../server/session.ts';

/** openai is OpenAI's Responses API; openai-chat is the older Chat Completions format that many other servers speak. */
export type Provider = 'anthropic' | 'openai' | 'openai-chat';
export const PROVIDERS: Provider[] = ['anthropic', 'openai', 'openai-chat'];
/** How to reach a model and how it takes part. */
export interface Talk {
  model: string;
  provider: Provider;
  baseUrl?: string;
  apiKey?: string;
  /** Roles of the agents; one director by default. */ team: Role[];
  /** Model replies allowed per agent. */ maxTurns: number;
  maxTokens: number;
  /** Conversation size at which old tool results are shortened. */ contextChars: number;
  /** Further request fields, for example reasoning effort. */ body?: Record<string, unknown>;
  /** Name of the output limit in the Chat Completions format; not sent unless given. */ outputField?: string;
}
export interface RunOptions extends Talk {
  mission: string;
  assist: Assist;
  realism?: RealismName;
  seed: number;
  outDir: string;
  port?: number;
}
export interface Usage {
  /** Input tokens neither read from nor written to a cache. */ input: number;
  cached: number;
  cacheWrite: number;
  output: number;
}
/** Asked before every request, with an upper bound of its tokens; the answer is told what was used, or null if unknown. */
export type Pay = (worst: { input: number; output: number }) => Promise<(used: Usage | null) => void>;
export interface Hooks {
  pay?: Pay;
  /** Reason to end the conversation before the next reply. */ stop?: () => string | null;
  /** Added to every agent's instructions. */ note?: string;
  record?: (entry: Record<string, unknown>) => void;
}
/** The model could not be reached or refused to answer. */
export class EndpointError extends Error {
  status: number | null;
  constructor(message: string, status: number | null = null) {
    super(message);
    this.status = status;
  }
}
interface ToolSpec {
  name: string;
  description?: string;
  inputSchema: unknown;
}
interface Call {
  id: string;
  name: string;
  args: unknown;
}
interface Reply {
  text: string;
  calls: Call[];
  used: Usage | null;
}

const FREE: Usage = { input: 0, cached: 0, cacheWrite: 0, output: 0 };
const NOT_SENT = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN']);
/** Sends a request, repeating it after passing failures. Every attempt is paid for separately. */
async function post(
  url: string,
  headers: Record<string, string>,
  payload: unknown,
  pay: () => ReturnType<Pay>,
  usage: (r: any) => Usage | null,
): Promise<any> {
  const body = JSON.stringify(payload);
  for (let i = 0; ; i++) {
    const pause = (least = 0): Promise<void> => new Promise((ok) => setTimeout(ok, Math.max(least, 1000 * 2 ** i))),
      settle = await pay();
    let r: Response, text: string;
    try {
      r = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body,
        signal: AbortSignal.timeout(600_000),
      });
      text = await r.text();
    } catch (e) {
      const why = (e as Error & { cause?: { code?: string } }).cause?.code;
      // A request cut off after it was sent may still be charged.
      settle(why && NOT_SENT.has(why) ? FREE : null);
      if (i < 3) {
        await pause();
        continue;
      }
      throw new EndpointError(`Model endpoint unreachable: ${(e as Error).message}${why ? ` (${why})` : ''}`);
    }
    if (r.ok) {
      let reply: any;
      try {
        reply = JSON.parse(text);
      } catch {
        settle(null);
        throw new EndpointError(`Model endpoint returned no JSON: ${text.slice(0, 200)}`, r.status);
      }
      settle(usage(reply));
      return reply;
    }
    settle(FREE);
    // An empty account does not fill up by waiting; too many requests at once pass.
    const spent = r.status === 429 && /insufficient_quota|credit_balance_exhausted|(spend|usage)_limit_exceeded/.test(text);
    if ((r.status === 429 || r.status >= 500) && !spent && i < 5) {
      await pause(Math.min(60, Number(r.headers.get('retry-after')) || 0) * 1000);
      continue;
    }
    throw new EndpointError(`Model endpoint returned ${r.status}: ${text.slice(0, 500)}`, r.status);
  }
}
const anthropicUsage = ({ usage: u }: any): Usage | null =>
  u
    ? {
        input: u.input_tokens ?? 0,
        cached: u.cache_read_input_tokens ?? 0,
        cacheWrite: u.cache_creation_input_tokens ?? 0,
        output: u.output_tokens ?? 0,
      }
    : null;
const openaiUsage = ({ usage: u }: any): Usage | null => {
  if (!u) return null;
  const cached = u.input_tokens_details?.cached_tokens ?? 0,
    cacheWrite = u.input_tokens_details?.cache_write_tokens ?? 0;
  return { input: (u.input_tokens ?? 0) - cached - cacheWrite, cached, cacheWrite, output: u.output_tokens ?? 0 };
};
const chatUsage = ({ usage: u }: any): Usage | null => {
  if (!u) return null;
  const cached = u.prompt_tokens_details?.cached_tokens ?? 0,
    cacheWrite = u.prompt_tokens_details?.cache_write_tokens ?? 0;
  return { input: (u.prompt_tokens ?? 0) - cached - cacheWrite, cached, cacheWrite, output: u.completion_tokens ?? 0 };
};
/** Arguments of a call as sent by the model; anything but an object is passed on so that the tool can object to it. */
const argsOf = (json: string | undefined): unknown => {
  let args: unknown;
  try {
    args = JSON.parse(json || '{}');
  } catch {
    args = null;
  }
  return typeof args !== 'object' || args === null || Array.isArray(args) ? { malformed_json: json } : args;
};
const bytes = (x: unknown): number => Buffer.byteLength(JSON.stringify(x));

/** Keeps one conversation with a model in the provider's own message format. */
export class Chat {
  private messages: any[] = [];
  /** Tokens of the conversation up to the last reply; null before one was counted. */ private counted: number | null = null;
  /** Bytes added since. A token is at least one byte. */ private fresh = 0;
  private pay: Pay;
  private o: Talk;
  private system: string;
  private tools: ToolSpec[];
  constructor(o: Talk, system: string, tools: ToolSpec[], pay: Pay = async () => () => undefined) {
    this.o = o;
    this.pay = pay;
    this.system = system;
    this.tools = tools;
  }
  private add(...l: any[]): void {
    this.messages.push(...l);
    this.fresh += bytes(l);
  }
  user(text: string): void {
    this.add({ role: 'user', content: text });
  }
  results(l: { call: Call; text: string; error: boolean }[]): void {
    if (this.o.provider === 'anthropic')
      this.add({
        role: 'user',
        content: l.map((x) => ({ type: 'tool_result', tool_use_id: x.call.id, content: x.text, is_error: x.error })),
      });
    else if (this.o.provider === 'openai')
      this.add(...l.map((x) => ({ type: 'function_call_output', call_id: x.call.id, output: x.text })));
    else this.add(...l.map((x) => ({ role: 'tool', tool_call_id: x.call.id, content: x.text })));
  }
  /**
   * Shortens the oldest tool results once the conversation grows large; recent ones stay whole. It then makes room for a
   * while, since every change of old text makes the provider's cache useless once.
   */
  private trim(): void {
    // Encrypted reasoning is long text that stands for few tokens.
    const size = (): number => JSON.stringify(this.messages, (k, v) => (k === 'encrypted_content' ? undefined : v)).length;
    let left = size();
    if (left < this.o.contextChars) return;
    const slots: { box: any; key: 'content' | 'output' }[] = this.messages.flatMap((m) =>
      m.role === 'tool'
        ? [{ box: m, key: 'content' as const }]
        : m.type === 'function_call_output'
          ? [{ box: m, key: 'output' as const }]
          : Array.isArray(m.content)
            ? m.content.filter((c: any) => c.type === 'tool_result').map((box: any) => ({ box, key: 'content' as const }))
            : [],
    );
    for (const { box, key } of slots.slice(0, -12)) {
      if (left < 0.7 * this.o.contextChars) return;
      if (box[key].length > 400) {
        left -= box[key].length - 330;
        box[key] = box[key].slice(0, 300) + ' [older result shortened]';
      }
    }
  }
  private async send(url: string, headers: Record<string, string>, payload: object, usage: (r: any) => Usage | null): Promise<any> {
    const full = { ...payload, ...this.o.body },
      // The margin covers framing and tool instructions added by the provider.
      worst = { input: 2000 + (this.counted === null ? bytes(full) : this.counted + this.fresh), output: this.o.maxTokens },
      r = await post(url, headers, full, () => this.pay(worst), usage),
      u = usage(r);
    this.counted = u && u.input + u.cached + u.cacheWrite + u.output;
    this.fresh = 0;
    return r;
  }
  async next(): Promise<Reply> {
    const o = this.o;
    this.trim();
    if (o.provider === 'anthropic') {
      const r = await this.send(
        `${o.baseUrl ?? 'https://api.anthropic.com'}/v1/messages`,
        { 'x-api-key': o.apiKey ?? '', 'anthropic-version': '2023-06-01' },
        {
          model: o.model,
          max_tokens: o.maxTokens,
          system: [{ type: 'text', text: this.system, cache_control: { type: 'ephemeral' } }],
          cache_control: { type: 'ephemeral' },
          tools: this.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema })),
          messages: this.messages,
        },
        anthropicUsage,
      );
      if (!Array.isArray(r.content)) throw new EndpointError(`Model endpoint sent no message: ${JSON.stringify(r).slice(0, 200)}`);
      this.messages.push({ role: 'assistant', content: r.content.length ? r.content : [{ type: 'text', text: '(no reply)' }] });
      return {
        text: r.content
          .filter((c: any) => c.type === 'text')
          .map((c: any) => c.text)
          .join('\n'),
        calls: r.content.filter((c: any) => c.type === 'tool_use').map((c: any) => ({ id: c.id, name: c.name, args: c.input })),
        used: anthropicUsage(r),
      };
    }
    if (o.provider === 'openai') {
      const r = await this.send(
        `${o.baseUrl ?? 'https://api.openai.com/v1'}/responses`,
        o.apiKey ? { authorization: `Bearer ${o.apiKey}` } : {},
        {
          model: o.model,
          max_output_tokens: o.maxTokens,
          // Nothing is kept by the provider: the whole conversation, encrypted reasoning included, is sent every time.
          store: false,
          include: ['reasoning.encrypted_content'],
          service_tier: 'default',
          // As a message, not as `instructions`, which newer models do not cache.
          input: [{ role: 'developer', content: this.system }, ...this.messages],
          tools: this.tools.map((t) => ({
            type: 'function',
            name: t.name,
            description: t.description,
            parameters: t.inputSchema,
            strict: false,
          })),
        },
        openaiUsage,
      );
      if (!Array.isArray(r.output) || r.status === 'failed')
        throw new EndpointError(`Model endpoint sent no message: ${JSON.stringify(r.error ?? r).slice(0, 200)}`);
      // A reply cut off at the output limit may end in half a call or in reasoning that led to nothing; neither can be sent back.
      let whole = r.output as any[];
      if (r.status === 'incomplete') {
        whole = whole.filter((x) => x.type !== 'function_call' || x.status === 'completed');
        while (whole.at(-1)?.type === 'reasoning') whole = whole.slice(0, -1);
      }
      this.messages.push(...(whole.length ? whole : [{ role: 'assistant', content: '(no reply)' }]));
      return {
        text: whole
          .filter((x) => x.type === 'message')
          .flatMap((x) => x.content.map((c: any) => c.text ?? c.refusal ?? ''))
          .join('\n'),
        calls: whole.filter((x) => x.type === 'function_call').map((x) => ({ id: x.call_id, name: x.name, args: argsOf(x.arguments) })),
        used: openaiUsage(r),
      };
    }
    const r = await this.send(
      `${o.baseUrl ?? 'https://api.openai.com/v1'}/chat/completions`,
      o.apiKey ? { authorization: `Bearer ${o.apiKey}` } : {},
      {
        model: o.model,
        ...(o.outputField ? { [o.outputField]: o.maxTokens } : {}),
        messages: [{ role: 'system', content: this.system }, ...this.messages],
        tools: this.tools.map((t) => ({
          type: 'function',
          function: { name: t.name, description: t.description, parameters: t.inputSchema },
        })),
      },
      chatUsage,
    );
    const m = r.choices?.[0]?.message;
    if (!m) throw new EndpointError(`Model endpoint sent no message: ${JSON.stringify(r).slice(0, 200)}`);
    this.messages.push(m);
    return {
      text: m.content ?? '',
      calls: (m.tool_calls ?? []).map((c: any) => ({ id: c.id, name: c.function.name, args: argsOf(c.function.arguments) })),
      used: chatUsage(r),
    };
  }
}

/** Instructions for one agent. `share` tells how a divided session splits its knowledge. */
export const prompt = (name: string, role: Role, team: string[], share?: { switching: boolean; roles: Role[] } | null): string =>
  `You are flying a space mission in the Farpoint simulator using its tools. The goal is the highest mission score. Begin with get_briefing and the guides you need, plan with numbers, fly, react to what happens, and call finish_mission when the objectives are met or cannot be. Never invent results: rely on tool output.${
    team.length > 1
      ? `\nYou are ${name} (${role}). Team: ${team.join(', ')}. All of you share one mission and clock. Only some tools are open to your role. Coordinate through post_message and read_messages; agree on go/no-go before launches and burns. When you have nothing to do now, reply briefly without calling a tool to pass the turn.`
      : ''
  }${
    share?.switching
      ? `\nYou fly alone, but you hold one role at a time and see only what that role sees. Roles: ${share.roles.join(', ')}. You start as ${role}; act_as takes another role.`
      : share
        ? '\nEach member sees only the readings of its own role, so tell the others the numbers they need and ask for the ones you need. Time can pass only once every member has called ready since the last advance. If advance is refused because someone is not ready, pass the turn.'
        : ''
  }`;

/** Distinct names for the members of a team. */
export const memberNames = (team: Role[]): string[] => team.map((r, i) => (team.indexOf(r) === i ? r : `${r}-${i + 1}`));

export interface Talked {
  turns: Record<string, number>;
  usage: Usage;
  error: Error | null;
  /** Reason given by the stop hook. */ stopped: string | null;
}
/** Lets the model fly the session served at a port until the mission ends, a limit is reached or nobody acts any more. */
export async function converse(session: Session, port: number, o: Talk, h: Hooks = {}): Promise<Talked> {
  const names = memberNames(o.team),
    usage: Usage = { ...FREE },
    agents: { name: string; chat: Chat; mcp: McpClient; turns: number }[] = [];
  let error: Error | null = null,
    stopped: string | null = null;
  const div = session.division,
    over = (): boolean => session.sim.u.mission.finished || (stopped ??= h.stop?.() ?? null) !== null;
  try {
    for (const [i, role] of o.team.entries()) {
      const mcp = new McpClient({ name: names[i], version: '1' });
      await mcp.connect(
        new StreamableHTTPClientTransport(
          new URL(
            `http://127.0.0.1:${port}/mcp?${new URLSearchParams({ name: names[i], role, ...(div ? { token: div.token(role) } : {}) })}`,
          ),
        ) as Parameters<McpClient['connect']>[0],
      );
      const about = prompt(
          names[i],
          role,
          names.map((n, k) => `${n} (${o.team[k]})`),
          div,
        ),
        chat = new Chat(o, h.note ? `${about}\n${h.note}` : about, (await mcp.listTools()).tools, h.pay);
      chat.user('The mission clock is yours. Begin.');
      agents.push({ name: names[i], chat, mcp, turns: 0 });
    }
    // Agents alternate; each keeps the floor until it stops calling tools or has used eight replies.
    // The run ends early only after three rounds in which nobody acted.
    for (let quiet = 0; quiet < 3 && !over() && agents.some((a) => a.turns < o.maxTurns);) {
      let acted = false;
      for (const a of agents) {
        for (let k = 0; k < (agents.length > 1 ? 8 : Infinity) && a.turns < o.maxTurns && !over(); k++) {
          const r = await a.chat.next();
          a.turns++;
          for (const u of ['input', 'cached', 'cacheWrite', 'output'] as const) usage[u] += r.used?.[u] ?? 0;
          h.record?.({ agent: a.name, turn: a.turns, text: r.text, calls: r.calls, used: r.used });
          if (!r.calls.length) {
            a.chat.user(
              agents.length > 1
                ? 'Your turn again. Check read_messages and get_briefing for changes.'
                : 'Continue the mission, or call finish_mission.',
            );
            break;
          }
          acted = true;
          const out: { call: Call; text: string; error: boolean }[] = [];
          let waits = false;
          for (const call of r.calls) {
            let text: string, bad: boolean;
            try {
              // Long coasts take real time to compute; the default client timeout is too short.
              const x = await a.mcp.callTool({ name: call.name, arguments: call.args as Record<string, unknown> }, undefined, {
                timeout: 3_600_000,
              });
              text = (x.content as { type: string; text?: string }[])
                .filter((c) => c.type === 'text')
                .map((c) => c.text)
                .join('\n');
              bad = !!x.isError;
            } catch (e) {
              text = `Tool call failed: ${(e as Error).message}`;
              bad = true;
            }
            waits ||= bad && !!div && call.name === 'advance' && text.startsWith('Not everyone is ready');
            out.push({ call, text, error: bad });
            h.record?.({ agent: a.name, tool: call.name, ok: !bad, result: text });
          }
          a.chat.results(out);
          // The others can only become ready once they have the floor.
          if (waits) break;
        }
      }
      quiet = acted ? 0 : quiet + 1;
    }
  } catch (e) {
    error = e as Error;
  }
  for (const a of agents) await a.mcp.close().catch(() => undefined);
  return { turns: Object.fromEntries(agents.map((a) => [a.name, a.turns])), usage, error, stopped };
}

export async function run(o: RunOptions): Promise<{ file: string; result: Record<string, unknown> }> {
  mkdirSync(o.outDir, { recursive: true });
  const session = new Session({ mission: o.mission, assist: o.assist, seed: o.seed, realism: o.realism, logDir: o.outDir });
  session.locked = true;
  const http = await serveHttp(session, o.port ?? 0),
    transcript: unknown[] = [],
    started = Date.now(),
    { turns, usage, error } = await converse(session, (http.address() as AddressInfo).port, o, { record: (e) => transcript.push(e) });
  http.closeAllConnections();
  http.close();
  const result = {
    ...session.report(),
    model: o.model,
    provider: o.provider,
    team: o.team,
    turns,
    tokens: { input: usage.input + usage.cached + usage.cacheWrite, output: usage.output },
    wallSeconds: Math.round((Date.now() - started) / 1000),
    error: error && error.message,
    log: session.logFile,
  };
  const file = join(o.outDir, `${new Date(started).toISOString().replace(/[:.]/g, '-')}-${o.mission}-result.json`);
  writeFileSync(file, JSON.stringify({ result, transcript }, null, 1));
  return { file, result };
}
