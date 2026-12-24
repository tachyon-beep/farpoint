import { mkdirSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Assist } from '../missions/types.ts';
import { serveHttp } from '../server/http.ts';
import { type RealismName, type Role, Session } from '../server/session.ts';

export interface RunOptions {
  mission: string;
  assist: Assist;
  realism?: RealismName;
  seed: number;
  model: string;
  provider: 'anthropic' | 'openai';
  baseUrl?: string;
  apiKey?: string;
  /** Roles of the agents; one director by default. */ team: Role[];
  /** Model replies allowed per agent. */ maxTurns: number;
  maxTokens: number;
  /** Conversation size at which old tool results are shortened. */ contextChars: number;
  outDir: string;
  port?: number;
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
  input: number;
  output: number;
  raw: unknown;
}

const post = async (url: string, headers: Record<string, string>, payload: unknown): Promise<any> => {
  for (let i = 0; ; i++) {
    const pause = (): Promise<void> => new Promise((ok) => setTimeout(ok, 1000 * 2 ** i));
    let r: Response;
    try {
      r = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(600_000),
      });
    } catch (e) {
      if (i < 3) {
        await pause();
        continue;
      }
      throw new Error(`Model endpoint unreachable: ${(e as Error).message}`);
    }
    if (r.ok) return r.json();
    const text = (await r.text()).slice(0, 500);
    if ((r.status === 429 || r.status >= 500) && i < 5) {
      await pause();
      continue;
    }
    throw new Error(`Model endpoint returned ${r.status}: ${text}`);
  }
};

/** Keeps one conversation with a model in the provider's own message format. */
class Chat {
  private messages: any[] = [];
  private o: RunOptions;
  private system: string;
  private tools: ToolSpec[];
  constructor(o: RunOptions, system: string, tools: ToolSpec[]) {
    this.o = o;
    this.system = system;
    this.tools = tools;
  }
  user(text: string): void {
    this.messages.push({ role: 'user', content: text });
  }
  results(l: { call: Call; text: string; error: boolean }[]): void {
    if (this.o.provider === 'anthropic')
      this.messages.push({
        role: 'user',
        content: l.map((x) => ({ type: 'tool_result', tool_use_id: x.call.id, content: x.text, is_error: x.error })),
      });
    else for (const x of l) this.messages.push({ role: 'tool', tool_call_id: x.call.id, content: x.text });
  }
  /** Shortens the oldest tool results once the conversation grows large; recent ones stay whole. */
  private trim(): void {
    const slots = this.messages.flatMap((m) =>
      m.role === 'tool' ? [m] : Array.isArray(m.content) ? m.content.filter((c: any) => c.type === 'tool_result') : [],
    );
    let size = JSON.stringify(this.messages).length;
    for (const x of slots.slice(0, -12)) {
      if (size < this.o.contextChars) return;
      if (x.content.length > 400) {
        size -= x.content.length - 330;
        x.content = x.content.slice(0, 300) + ' [older result shortened]';
      }
    }
  }
  async next(): Promise<Reply> {
    const o = this.o;
    this.trim();
    if (o.provider === 'anthropic') {
      const r = await post(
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
      );
      this.messages.push({ role: 'assistant', content: r.content.length ? r.content : [{ type: 'text', text: '(no reply)' }] });
      return {
        text: r.content
          .filter((c: any) => c.type === 'text')
          .map((c: any) => c.text)
          .join('\n'),
        calls: r.content.filter((c: any) => c.type === 'tool_use').map((c: any) => ({ id: c.id, name: c.name, args: c.input })),
        input: (r.usage?.input_tokens ?? 0) + (r.usage?.cache_read_input_tokens ?? 0) + (r.usage?.cache_creation_input_tokens ?? 0),
        output: r.usage?.output_tokens ?? 0,
        raw: r.stop_reason,
      };
    }
    const r = await post(
      `${o.baseUrl ?? 'https://api.openai.com/v1'}/chat/completions`,
      o.apiKey ? { authorization: `Bearer ${o.apiKey}` } : {},
      {
        model: o.model,
        messages: [{ role: 'system', content: this.system }, ...this.messages],
        tools: this.tools.map((t) => ({
          type: 'function',
          function: { name: t.name, description: t.description, parameters: t.inputSchema },
        })),
      },
    );
    const m = r.choices[0].message;
    this.messages.push(m);
    return {
      text: m.content ?? '',
      calls: (m.tool_calls ?? []).map((c: any) => {
        let args: unknown;
        try {
          args = JSON.parse(c.function.arguments || '{}');
        } catch {
          args = null;
        }
        if (typeof args !== 'object' || args === null || Array.isArray(args)) args = { malformed_json: c.function.arguments };
        return { id: c.id, name: c.function.name, args };
      }),
      input: r.usage?.prompt_tokens ?? 0,
      output: r.usage?.completion_tokens ?? 0,
      raw: r.choices[0].finish_reason,
    };
  }
}

const prompt = (name: string, role: Role, team: string[]): string =>
  `You are flying a space mission in the Farpoint simulator using its tools. The goal is the highest mission score. Begin with get_briefing and the guides you need, plan with numbers, fly, react to what happens, and call finish_mission when the objectives are met or cannot be. Never invent results: rely on tool output.${
    team.length > 1
      ? `\nYou are ${name} (${role}). Team: ${team.join(', ')}. All of you share one mission and clock. Only some tools are open to your role. Coordinate through post_message and read_messages; agree on go/no-go before launches and burns. When you have nothing to do now, reply briefly without calling a tool to pass the turn.`
      : ''
  }`;

export async function run(o: RunOptions): Promise<{ file: string; result: Record<string, unknown> }> {
  mkdirSync(o.outDir, { recursive: true });
  const session = new Session({ mission: o.mission, assist: o.assist, seed: o.seed, realism: o.realism, logDir: o.outDir });
  session.locked = true;
  const http = await serveHttp(session, o.port ?? 0),
    port = (http.address() as AddressInfo).port,
    names = o.team.map((r, i) => (o.team.indexOf(r) === i ? r : `${r}-${i + 1}`));
  const transcript: unknown[] = [],
    usage = { input: 0, output: 0 },
    started = Date.now();
  let error: string | null = null;
  const agents: { name: string; chat: Chat; mcp: McpClient; turns: number }[] = [];
  try {
    for (const [i, role] of o.team.entries()) {
      const mcp = new McpClient({ name: names[i], version: '1' });
      await mcp.connect(
        new StreamableHTTPClientTransport(
          new URL(`http://127.0.0.1:${port}/mcp?name=${encodeURIComponent(names[i])}&role=${role}`),
        ) as Parameters<McpClient['connect']>[0],
      );
      const chat = new Chat(
        o,
        prompt(
          names[i],
          role,
          names.map((n, k) => `${n} (${o.team[k]})`),
        ),
        (await mcp.listTools()).tools,
      );
      chat.user('The mission clock is yours. Begin.');
      agents.push({ name: names[i], chat, mcp, turns: 0 });
    }
    // Agents alternate; each keeps the floor until it stops calling tools or has used eight replies.
    // The run ends early only after three rounds in which nobody acted.
    for (let quiet = 0; quiet < 3 && !session.sim.u.mission.finished && agents.some((a) => a.turns < o.maxTurns);) {
      let acted = false;
      for (const a of agents) {
        for (let k = 0; k < (agents.length > 1 ? 8 : Infinity) && a.turns < o.maxTurns && !session.sim.u.mission.finished; k++) {
          const r = await a.chat.next();
          a.turns++;
          usage.input += r.input;
          usage.output += r.output;
          transcript.push({ agent: a.name, turn: a.turns, text: r.text, calls: r.calls });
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
            out.push({ call, text, error: bad });
            transcript.push({ agent: a.name, tool: call.name, ok: !bad, result: text });
          }
          a.chat.results(out);
        }
      }
      quiet = acted ? 0 : quiet + 1;
    }
  } catch (e) {
    error = (e as Error).message;
  }
  for (const a of agents) await a.mcp.close().catch(() => undefined);
  http.closeAllConnections();
  http.close();
  const result = {
    ...session.report(),
    model: o.model,
    provider: o.provider,
    team: o.team,
    turns: Object.fromEntries(agents.map((a) => [a.name, a.turns])),
    tokens: usage,
    wallSeconds: Math.round((Date.now() - started) / 1000),
    error,
    log: session.logFile,
  };
  const file = join(o.outDir, `${new Date(started).toISOString().replace(/[:.]/g, '-')}-${o.mission}-result.json`);
  writeFileSync(file, JSON.stringify({ result, transcript }, null, 1));
  return { file, result };
}
