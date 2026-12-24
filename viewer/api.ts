import type { FramesView, StateView, SystemView, ToolReply } from '../src/server/contract.ts';

async function get<T>(url: string): Promise<T> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return (await r.json()) as T;
}
export const getSystem = (): Promise<SystemView> => get('/api/system');
export const getState = (): Promise<StateView> => get('/api/state');
export const getFrames = (since: number): Promise<FramesView> => get(`/api/frames?since=${since}`);

/** Calls a tool. Transport failures come back as a failed reply so callers handle one shape. */
export async function callTool(name: string, args: Record<string, unknown> = {}): Promise<ToolReply> {
  try {
    const r = await fetch('/api/tool', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, args }),
    });
    const text = await r.text();
    try {
      return JSON.parse(text) as ToolReply;
    } catch {
      return { ok: false, text: text || `HTTP ${r.status}` };
    }
  } catch {
    return { ok: false, text: 'The server is not reachable.' };
  }
}
