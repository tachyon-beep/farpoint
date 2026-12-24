import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { channelsOf, readAll } from '../core/instruments.ts';
import type { Vessel } from '../core/types.ts';
import type { FramesView, TelemetryView } from './contract.ts';
import { mcpFor } from './mcp.ts';
import { stateView, systemView } from './views.ts';
import { type Client, type Role, ROLES, type Session } from './session.ts';
import { seen } from './tools/shared.ts';

const ROOT = fileURLToPath(new URL('../../viewer/', import.meta.url));
const TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.map': 'application/json',
};

export function framesView(s: Session, since: number): FramesView {
  const { frames, frameBase } = s.sim,
    first = Math.min(Math.max(since, frameBase), frameBase + frames.length),
    out = frames.slice(first - frameBase, first - frameBase + 3000);
  return { first, next: first + out.length, frames: out };
}

/** The same readings as get_telemetry, under the same condition of contact unless a referee asks. */
function telemetryView(s: Session, v: Vessel, referee: boolean): TelemetryView {
  const contact = seen(s, v);
  if (!contact && !referee) return { vessel: v.id, contact, channels: [], rows: [] };
  const { ut } = s.sim.u,
    channels = channelsOf(v),
    past = (s.sim.history.get(v.id) ?? []).filter((r) => r.ut < ut);
  return {
    vessel: v.id,
    contact,
    channels,
    rows: [...past, { ut, ...readAll(s.sim.u, v) } as Record<string, number>].map((r) => [
      r.ut,
      ...channels.map((k) => (Number.isFinite(r[k]) ? +r[k].toPrecision(5) : null)),
    ]),
  };
}

async function body(req: IncomingMessage): Promise<unknown> {
  const parts: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    n += (c as Buffer).length;
    if (n > 4e6) throw new Error('request too large');
    parts.push(c as Buffer);
  }
  return parts.length ? JSON.parse(Buffer.concat(parts).toString()) : undefined;
}

/**
 * Serves MCP at /mcp, the JSON API at /api and the viewer at /. Listens on localhost only unless a host is given.
 * `referee` is the referee's token in an undivided session, where everybody else needs none; a divided one has its own.
 */
export function serveHttp(s: Session, port: number, host = '127.0.0.1', allow: string[] = [], referee?: string): Promise<HttpServer> {
  const links = new Map<string, StreamableHTTPServerTransport>(),
    viewer: Client = { name: 'viewer', role: 'director', calls: 0, errors: 0, seen: 0, online: true },
    callers = new Map<string, Client>();
  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? '/', 'http://x'),
      json = (code: number, o: unknown): void => {
        res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(o));
      };
    // Reject cross-site and DNS-rebinding requests: pages elsewhere must not fly the mission.
    const from = req.headers.origin,
      at = req.headers.host ?? '';
    if (from && new URL(from).host !== at) return json(403, { error: 'cross-origin requests are not allowed' });
    const hostname = at.replace(/:\d+$/, '');
    if (!/^(\d+\.\d+\.\d+\.\d+|localhost|\[[0-9a-f:]+\])$/i.test(hostname) && !allow.includes(hostname))
      return json(403, { error: `host '${hostname}' is not allowed; start the server with --allow-host ${hostname}` });
    const div = s.division,
      token = url.searchParams.get('token') ?? /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '',
      seat = div ? div.tokens.get(token) : referee && token === referee ? 'referee' : undefined,
      open = url.pathname === '/mcp' || url.pathname.startsWith('/api/');
    if (div && open && !seat) return json(401, { error: 'This is a divided session: every request needs the token of its member.' });
    if (!div && referee && open && token && !seat) return json(401, { error: 'Unknown token; without one this session is open to all.' });
    const watching = seat === 'referee';
    if (watching && url.pathname === '/mcp') return json(403, { error: 'The referee token is for watching only.' });
    if (div && open && !watching && !['/mcp', '/api/tool'].includes(url.pathname))
      return json(403, { error: 'Members use tools; this address is for the referee.' });
    if (watching && url.pathname === '/api/tool') return json(403, { error: 'The referee token is for watching only.' });
    const role = (div && !watching && seat ? seat : (url.searchParams.get('role') ?? 'director')) as Role,
      name = url.searchParams.get('name') ?? role;
    if (!ROLES.includes(role)) return json(400, { error: `role must be one of ${ROLES.join(', ')}` });
    if (url.pathname === '/mcp') {
      const id = req.headers['mcp-session-id'] as string | undefined;
      let t = id ? links.get(id) : undefined;
      if (id && !t) return json(404, { jsonrpc: '2.0', error: { code: -32001, message: 'Unknown MCP session' }, id: null });
      if (!t) {
        if (req.method !== 'POST') return json(400, { jsonrpc: '2.0', error: { code: -32000, message: 'Initialise first' }, id: null });
        const first = (await body(req)) as { method?: string } | { method?: string }[] | undefined;
        if (!(Array.isArray(first) ? first : [first]).some((m) => m?.method === 'initialize'))
          return json(400, { jsonrpc: '2.0', error: { code: -32000, message: 'Initialise first' }, id: null });
        const who = s.join(name, role),
          link = new StreamableHTTPServerTransport({
            sessionIdGenerator: randomUUID,
            enableJsonResponse: true,
            onsessioninitialized: (sid) => {
              links.set(sid, link);
            },
          });
        link.onclose = () => {
          if (link.sessionId) links.delete(link.sessionId);
          who.online = false;
        };
        await mcpFor(s, who).connect(link as Parameters<ReturnType<typeof mcpFor>['connect']>[0]);
        await link.handleRequest(req, res, first);
        return;
      }
      await t.handleRequest(req, res, req.method === 'POST' ? await body(req) : undefined);
      return;
    }
    if (url.pathname === '/api/system') return json(200, systemView(s));
    if (url.pathname === '/api/state') return json(200, stateView(s, { referee: watching }));
    if (url.pathname === '/api/telemetry') {
      const v = s.sim.find(url.searchParams.get('vessel') ?? '');
      return v?.kind === 'craft' ? json(200, telemetryView(s, v, watching)) : json(404, { error: 'no such vessel' });
    }
    if (url.pathname === '/api/frames') return json(200, framesView(s, Number(url.searchParams.get('since')) || 0));
    if (url.pathname === '/api/report') return json(200, s.report());
    if (url.pathname === '/api/tool' && req.method === 'POST') {
      const b = (await body(req)) as { name: string; args?: unknown };
      let who = viewer;
      if (div || url.searchParams.has('name') || url.searchParams.has('role')) {
        const k = `${name}/${role}`;
        who = callers.get(k) ?? s.join(name, role);
        callers.set(k, who);
      }
      who.seen = who === viewer ? s.messages.length : who.seen;
      const r = s.call(b.name, b.args, who);
      return json(200, { ...r, data: r.data ?? null, image: r.image?.toString('base64') });
    }
    if (req.method !== 'GET' || url.pathname.startsWith('/api/')) return json(404, { error: 'not found' });
    const rel = normalize(url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
    if (rel.startsWith('..') || !(extname(rel) in TYPES)) return json(404, { error: 'not found' });
    try {
      const f = await readFile(join(ROOT, rel));
      res.writeHead(200, { 'content-type': TYPES[extname(rel)], 'cache-control': 'no-cache' }).end(f);
    } catch {
      json(404, { error: rel.startsWith('dist') ? 'viewer not built: run npm run build:viewer' : 'not found' });
    }
  };
  const srv = createServer((req, res) => {
    handle(req, res).catch((e: Error) => {
      if (!res.headersSent) res.writeHead(400, { 'content-type': 'application/json', connection: 'close' });
      res.end(JSON.stringify({ error: e.message }));
    });
  });
  return new Promise((ok, no) => {
    srv.once('error', no);
    srv.listen(port, host, () => ok(srv));
  });
}
